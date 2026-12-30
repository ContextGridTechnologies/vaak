use crate::providers::errors::ProviderError;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::{Client, Method, Url};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    sync::OnceLock,
    time::{Duration, Instant},
};
use tauri_plugin_opener::OpenerExt;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::{mpsc, Mutex},
};
use uuid::Uuid;

pub mod billing;

type Result<T> = std::result::Result<T, ProviderError>;
struct Session {
    access: String,
    expires: Instant,
}
static SESSION: Mutex<Option<Session>> = Mutex::const_new(None);
static LOGIN: Mutex<()> = Mutex::const_new(());
static LIVE: Mutex<Option<LiveUpload>> = Mutex::const_new(None);

struct LiveUpload {
    id: String,
    audio: mpsc::Sender<Option<Vec<u8>>>,
    response: tokio::task::JoinHandle<Result<Value>>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum LiveAction {
    Start { language: Option<String> },
    Audio { bytes: Vec<u8> },
    Finish,
    Cancel,
}

fn live_audio_stream(
    receiver: mpsc::Receiver<Option<Vec<u8>>>,
) -> impl futures_util::Stream<Item = std::io::Result<Vec<u8>>> {
    // Only Finish may end a billable upload cleanly. Dropping the last sender
    // during cancellation or shutdown must interrupt the HTTP body.
    futures_util::stream::unfold(Some(receiver), |receiver| async {
        let mut receiver = receiver?;
        match receiver.recv().await {
            Some(Some(chunk)) => Some((Ok(chunk), Some(receiver))),
            Some(None) => None,
            None => Some((
                Err(std::io::Error::new(
                    std::io::ErrorKind::UnexpectedEof,
                    "Managed audio upload was not finalized",
                )),
                None,
            )),
        }
    })
}

pub async fn live(id: String, action: LiveAction) -> Result<Value> {
    request_id(&id)?;
    let mut active = LIVE.lock().await;
    match action {
        LiveAction::Start { language } => {
            let language = managed_language(language)?;
            if active.is_some() {
                return Err(error("cloud_busy", "Another managed recording is active."));
            }
            let (sender, receiver) = mpsc::channel(8);
            let body = reqwest::Body::wrap_stream(live_audio_stream(receiver));
            let url = format!("{}/v1/transcriptions/live", base()?);
            let http = client()?;
            let key = id.clone();
            let response = tokio::spawn(async move {
                let token = access().await?;
                let response = http
                    .post(url)
                    .query(&[("language", language)])
                    .bearer_auth(&token)
                    .header("Content-Type", "application/octet-stream")
                    .header("Idempotency-Key", &key)
                    .body(body)
                    .send()
                    .await;
                match response {
                    Ok(response) if response.status() == 202 => poll(&key).await,
                    Ok(response) => decode_authenticated(response, &token).await,
                    Err(_) => poll(&key).await,
                }
            });
            *active = Some(LiveUpload {
                id,
                audio: sender,
                response,
            });
            Ok(Value::Null)
        }
        LiveAction::Audio { bytes } => {
            if bytes.is_empty() || bytes.len() % 2 != 0 || bytes.len() > 32_000 {
                return Err(error("cloud_audio", "Invalid managed audio chunk."));
            }
            let sender = active
                .as_ref()
                .filter(|upload| upload.id == id)
                .ok_or_else(|| error("cloud_pending", "Managed recording is unavailable."))?
                .audio
                .clone();
            drop(active);
            // Finish retrieves a response even if the server has already rejected the upload.
            let _ = sender.send(Some(bytes)).await;
            Ok(Value::Null)
        }
        LiveAction::Finish | LiveAction::Cancel => {
            if !active.as_ref().is_some_and(|upload| upload.id == id) {
                return if matches!(action, LiveAction::Cancel) {
                    Ok(Value::Null)
                } else {
                    Err(error(
                        "cloud_pending",
                        "Managed recording is unavailable. Check its request status.",
                    ))
                };
            }
            let LiveUpload {
                audio, response, ..
            } = active.take().expect("validated live upload");
            drop(active);
            if matches!(action, LiveAction::Cancel) {
                response.abort();
                return Ok(Value::Null);
            }
            let _ = audio.send(None).await;
            response.await.map_err(network)?
        }
    }
}

fn error(code: &str, message: &str) -> ProviderError {
    ProviderError::new(code, message)
}
fn network(_: impl std::fmt::Display) -> ProviderError {
    error(
        "cloud_network",
        "Managed service could not be reached. Check your connection and try again.",
    )
}
fn entry() -> Result<keyring::Entry> {
    // Separate from provider credentials; renderer code can never read this namespace.
    let base = base()?;
    let account = format!(
        "refresh.{}",
        URL_SAFE_NO_PAD.encode(Sha256::digest(base.as_bytes()))
    );
    keyring::Entry::new("ai.vaak.desktop.cloud", &account).map_err(|_| {
        error(
            "cloud_keychain",
            "Unable to access the account credential store",
        )
    })
}
fn validate_base(value: &str, development: bool) -> Result<String> {
    let url = Url::parse(value)
        .map_err(|_| error("cloud_configuration", "Invalid managed service URL"))?;
    let local = matches!(
        url.host_str(),
        Some("127.0.0.1" | "localhost" | "[::1]" | "::1")
    );
    if url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !(url.scheme() == "https" || (development && local && url.scheme() == "http"))
    {
        return Err(error(
            "cloud_configuration",
            "Managed service requires HTTPS (loopback HTTP is development only)",
        ));
    }
    Ok(value.trim_end_matches('/').to_string())
}
fn base() -> Result<String> {
    validate_base(
        option_env!("VITE_CLOUD_BASE_URL")
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                error(
                    "cloud_disabled",
                    "Managed Vaak is not configured in this build",
                )
            })?,
        cfg!(debug_assertions),
    )
}
fn client() -> Result<&'static Client> {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    if let Some(client) = CLIENT.get() {
        return Ok(client);
    }
    // Never forward account credentials through redirects to another destination.
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(network)?;
    let _ = CLIENT.set(client);
    Ok(CLIENT.get().expect("cloud client initialized"))
}
async fn decode(response: reqwest::Response) -> Result<Value> {
    let status = response.status();
    let body: Value = response.json().await.map_err(network)?;
    if status.is_success() {
        return Ok(body);
    }
    let mut failure = error(
        body["error"]["code"]
            .as_str()
            .unwrap_or("cloud_request_failed"),
        body["error"]["message"]
            .as_str()
            .unwrap_or("Managed request failed. Recording is preserved."),
    );
    failure.request_id = body["error"]["requestId"].as_str().map(str::to_string);
    failure.retryable = body["error"]["retryable"].as_bool();
    Err(failure)
}
async fn public_post(path: &str, body: Value) -> Result<Value> {
    decode(
        client()?
            .post(format!("{}{path}", base()?))
            .json(&body)
            .send()
            .await
            .map_err(network)?,
    )
    .await
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Tokens {
    access_token: String,
    refresh_token: String,
    expires_in: u64,
}
fn cached_access(session: &Option<Session>, now: Instant) -> Option<String> {
    session
        .as_ref()
        .filter(|current| current.expires > now)
        .map(|current| current.access.clone())
}
// Keep keychain removal and remote revocation atomic with respect to refresh and login writes.
async fn clear_session<F, Fut>(store: &Mutex<Option<Session>>, clear: F) -> Result<()>
where
    F: FnOnce(Option<Session>) -> Fut,
    Fut: std::future::Future<Output = Result<()>>,
{
    let mut session = store.lock().await;
    let result = clear(session.take()).await;
    drop(session);
    result
}
fn save_session(credential: &keyring::Entry, value: Value) -> Result<Session> {
    let tokens: Tokens = serde_json::from_value(value).map_err(network)?;
    if tokens.access_token.is_empty() || tokens.refresh_token.is_empty() || tokens.expires_in == 0 {
        return Err(error("cloud_session", "Invalid account session"));
    }
    credential
        .set_password(&tokens.refresh_token)
        .map_err(|_| {
            error(
                "cloud_keychain",
                "Unable to securely save the account session",
            )
        })?;
    Ok(Session {
        access: tokens.access_token,
        expires: Instant::now() + Duration::from_secs(tokens.expires_in.saturating_sub(30)),
    })
}
async fn remember(value: Value) -> Result<()> {
    // A keychain write before this lock could restore credentials after concurrent sign-out.
    let mut session = SESSION.lock().await;
    *session = Some(save_session(&entry()?, value)?);
    Ok(())
}
async fn access() -> Result<String> {
    access_with(&SESSION, refresh_session()).await
}
async fn access_with(
    store: &'static Mutex<Option<Session>>,
    refresh: impl std::future::Future<Output = Result<Session>> + Send + 'static,
) -> Result<String> {
    let mut session = store.lock().await;
    if let Some(current) = cached_access(&session, Instant::now()) {
        return Ok(current);
    }
    // Refresh rotates a single-use credential. If the upload is cancelled, the
    // task still owns the guard until the keychain and cache are both updated.
    tokio::spawn(async move {
        let next = refresh.await?;
        let access = next.access.clone();
        *session = Some(next);
        Ok(access)
    })
    .await
    .map_err(network)?
}
async fn refresh_session() -> Result<Session> {
    let credential = entry()?;
    let refresh = credential.get_password().map_err(|e| match e {
        keyring::Error::NoEntry => error(
            "cloud_sign_in_required",
            "Sign in to Managed Vaak in Settings",
        ),
        _ => error("cloud_keychain", "Could not read the saved session"),
    })?;
    let result = public_post("/v1/auth/refresh", json!({"refreshToken":refresh})).await;
    finish_refresh(&credential, &refresh, result)
}
fn finish_refresh(
    credential: &keyring::Entry,
    previous: &str,
    result: Result<Value>,
) -> Result<Session> {
    // A rejected refresh must not be replayed on every recording. A network
    // failure alone says nothing about the validity of a saved credential.
    if matches!(&result, Err(e) if e.code == "invalid_session")
        && credential
            .get_password()
            .is_ok_and(|stored| stored == previous)
    {
        credential
            .delete_credential()
            .map_err(|_| error("cloud_keychain", "Could not remove the rejected session"))?;
    }
    save_session(credential, result?)
}
async fn decode_authenticated(response: reqwest::Response, token: &str) -> Result<Value> {
    let unauthorized = response.status() == 401;
    let result = decode(response).await;
    if unauthorized && matches!(&result, Err(e) if e.code == "invalid_session") {
        let mut session = SESSION.lock().await;
        if session
            .as_ref()
            .is_some_and(|current| current.access == token)
        {
            *session = None;
        }
    }
    result
}
async fn read_as(path: &str, token: &str) -> Result<Value> {
    let response = client()?
        .request(Method::GET, format!("{}{path}", base()?))
        .bearer_auth(token)
        .send()
        .await
        .map_err(network)?;
    decode_authenticated(response, token).await
}

pub async fn get(path: &str) -> Result<Value> {
    let read = |token: String| async move { read_as(path, &token).await };
    // Retry only a read rejected by the API. Never replay a failed rotation
    // or a potentially billable upload.
    let result = read(access().await?).await;
    if matches!(&result, Err(e) if e.code == "invalid_session") {
        return read(access().await?).await;
    }
    result
}
pub async fn capabilities() -> Result<Value> {
    if base().is_err() {
        return Ok(
            json!({"loginEnabled":false,"managedEnabled":false,"paymentsEnabled":false,"maxDurationMs":300000,"model":"managed-v1"}),
        );
    }
    decode(
        client()?
            .get(format!("{}/v1/capabilities", base()?))
            .send()
            .await
            .map_err(network)?,
    )
    .await
}
pub async fn account() -> Result<Value> {
    if base().is_err() {
        return Ok(Value::Null);
    }
    match get("/v1/me").await {
        Err(e) if e.code == "cloud_sign_in_required" => Ok(Value::Null),
        other => other,
    }
}
fn managed_status(
    managed_enabled: bool,
    account: &Value,
    wallet: &Value,
) -> crate::providers::ProviderStatus {
    let configured = managed_enabled && account["status"].as_str() == Some("active");
    let available_ms = wallet["availableMs"].as_u64().unwrap_or(0);
    crate::providers::ProviderStatus {
        provider_id: "vaak".to_string(),
        configured,
        config_complete: configured
            && available_ms >= 1000
            && wallet.get("liveEligible").is_none_or(|value| value == true),
    }
}
pub async fn status() -> Result<crate::providers::ProviderStatus> {
    let enabled = capabilities().await?["managedEnabled"]
        .as_bool()
        .unwrap_or(false);
    if !enabled {
        return Ok(managed_status(false, &Value::Null, &Value::Null));
    }
    let current = account().await?;
    let wallet = if current.is_null() {
        Value::Null
    } else {
        get("/v1/wallet").await?
    };
    Ok(managed_status(enabled, &current, &wallet))
}
pub async fn logout() -> Result<()> {
    clear_session(&SESSION, |current| async move {
        // Remove local credentials first so an offline service cannot prevent local sign-out.
        let entry = entry()?;
        let refresh = match entry.get_password() {
            Ok(value) => Some(value),
            Err(keyring::Error::NoEntry) => None,
            Err(_) => {
                return Err(error(
                    "cloud_keychain",
                    "Could not read the saved session for revocation",
                ))
            }
        };
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(_) => {
                return Err(error(
                    "cloud_keychain",
                    "Could not remove saved account credentials",
                ))
            }
        }
        let token = match cached_access(&current, Instant::now()) {
            Some(access) => Some(access),
            None => {
                if let Some(refresh) = refresh {
                    // Never save rotated tokens after local credentials have been removed.
                    let value = public_post("/v1/auth/refresh", json!({"refreshToken":refresh}))
                        .await
                        .map_err(|_| error("cloud_logout", "Signed out on this device; remote session revocation could not be confirmed"))?;
                    Some(
                        serde_json::from_value::<Tokens>(value)
                            .map_err(network)?
                            .access_token,
                    )
                } else {
                    None
                }
            }
        };
        if let Some(token) = token {
            let response = client()?
                .post(format!("{}/v1/auth/logout", base()?))
                .bearer_auth(token)
                .send()
                .await;
            if !matches!(response, Ok(response) if response.status().is_success()) {
                return Err(error(
                    "cloud_logout",
                    "Signed out on this device; remote session revocation could not be confirmed",
                ));
            }
        }
        Ok(())
    })
    .await
}

fn parse_callback(target: &str, flow: &str, state: &str) -> Result<String> {
    let invalid = || error("cloud_callback", "Invalid account callback");
    if !target.starts_with("/callback?") {
        return Err(invalid());
    }
    let url = Url::parse(&format!("http://127.0.0.1{target}")).map_err(|_| invalid())?;
    if url.path() != "/callback" {
        return Err(invalid());
    }
    let pairs: Vec<_> = url.query_pairs().collect();
    let unique = |name: &str| {
        let values: Vec<_> = pairs.iter().filter(|(k, _)| k == name).collect();
        if values.len() == 1 {
            Some(values[0].1.as_ref())
        } else {
            None
        }
    };
    if unique("flowId") != Some(flow) || unique("state") != Some(state) {
        return Err(invalid());
    }
    unique("handoffCode")
        .filter(|s| !s.is_empty() && s.len() <= 1024)
        .map(str::to_string)
        .ok_or_else(invalid)
}
fn validate_authorization_url(value: &str) -> Result<()> {
    let url = Url::parse(value).map_err(network)?;
    // Only hosted Supabase Auth may open for managed Google login. Do not
    // accept lookalike suffixes, credentials, arbitrary paths or insecure ports.
    if url.scheme() != "https"
        || !url
            .host_str()
            .is_some_and(|host| host.ends_with(".supabase.co"))
        || url.port_or_known_default() != Some(443)
        || url.path() != "/auth/v1/authorize"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(error("cloud_login", "Untrusted sign-in authorization URL"));
    }
    Ok(())
}
pub async fn login(app: tauri::AppHandle) -> Result<Value> {
    let _login = LOGIN
        .try_lock()
        .map_err(|_| error("cloud_login_pending", "Sign-in is already in progress"))?;
    let listener = TcpListener::bind("127.0.0.1:0").await.map_err(network)?;
    let port = listener.local_addr().map_err(network)?.port();
    let verifier = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let started = public_post("/v1/auth/google/start",json!({"desktopChallenge":challenge,"loopbackUri":format!("http://127.0.0.1:{port}/callback")})).await?;
    let flow = started["flowId"]
        .as_str()
        .ok_or_else(|| error("cloud_login", "Missing login flow"))?;
    let state = started["state"]
        .as_str()
        .ok_or_else(|| error("cloud_login", "Missing login state"))?;
    let authorization = started["authorizationUrl"]
        .as_str()
        .ok_or_else(|| error("cloud_login", "Missing Google authorization URL"))?;
    validate_authorization_url(authorization)?;
    app.opener()
        .open_url(authorization, None::<&str>)
        .map_err(network)?;
    // A bounded listener prevents arbitrary local connections keeping a login alive forever.
    let code = tokio::time::timeout(Duration::from_secs(180),async {
        for _ in 0..32 {
            let (mut socket, peer) = listener.accept().await.map_err(network)?;
            if !peer.ip().is_loopback() { continue; }
            let mut bytes = Vec::new();
            let read = tokio::time::timeout(Duration::from_secs(2),async {
                loop {
                    let mut chunk = [0u8;1024];
                    let n=socket.read(&mut chunk).await.map_err(network)?;
                    if n==0 {break;}
                    bytes.extend_from_slice(&chunk[..n]);
                    if bytes.len()>8192 {return Err(error("cloud_callback","Callback headers too large"));}
                    if bytes.windows(4).any(|s| s==b"\r\n\r\n") {break;}
                }
                Ok(())
            }).await;
            if !matches!(read,Ok(Ok(()))) {continue;}
            let text=String::from_utf8_lossy(&bytes);
            let parts:Vec<_> = text.lines().next().unwrap_or_default().split_whitespace().collect();
            let parsed = if parts.len()==3 && parts[0]=="GET" {parse_callback(parts[1],flow,state)} else {Err(error("cloud_callback","Invalid callback request"))};
            let response = if parsed.is_ok() {"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\nYou can return to Vaak."} else {"HTTP/1.1 400 Bad Request\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\nInvalid callback."};
            let _ = tokio::time::timeout(Duration::from_secs(2),socket.write_all(response.as_bytes())).await;
            if let Ok(code)=parsed {return Ok(code);}
        }
        Err(error("cloud_callback", "Too many invalid account callbacks"))
    }).await.map_err(|_| error("cloud_login_timeout", "Sign-in timed out. Try again."))??;
    remember(
        public_post(
            "/v1/auth/google/exchange",
            json!({"flowId":flow,"handoffCode":code,"verifier":verifier}),
        )
        .await?,
    )
    .await?;
    account().await
}
fn request_id(value: &str) -> Result<()> {
    Uuid::parse_str(value).map(|_| ()).map_err(|_| {
        error(
            "cloud_request_id",
            "Managed transcription requires a persisted request UUID",
        )
    })
}
pub async fn poll(id: &str) -> Result<Value> {
    request_id(id)?;
    let pending = || {
        error("cloud_pending", "Transcription is still pending. Retry checks this same request without another charge.")
    };
    let deadline = Instant::now() + Duration::from_secs(120);
    for _ in 0..60 {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(pending());
        }
        let value = tokio::time::timeout(remaining, get(&format!("/v1/transcriptions/{id}")))
            .await
            .map_err(|_| pending())??;
        if value.get("text").and_then(Value::as_str).is_some() {
            return Ok(value);
        }
        if matches!(value["status"].as_str(), Some("failed" | "released")) {
            return Err(error(
                "cloud_transcription_failed",
                "Managed transcription failed. Start a new recording to create a new request.",
            ));
        }
        tokio::time::sleep(
            Duration::from_secs(2).min(deadline.saturating_duration_since(Instant::now())),
        )
        .await;
    }
    Err(error(
        "cloud_pending",
        "Transcription is still pending. Retry checks this same request without another charge.",
    ))
}
fn recover_by_polling(code: &str) -> bool {
    code == "cloud_network"
}
pub async fn transcribe(
    id: &str,
    audio: Vec<u8>,
    mime: &str,
    language: Option<String>,
) -> Result<Value> {
    request_id(id)?;
    if mime != "audio/wav" || audio.len() > 9_600_044 || audio.len() < 44 {
        return Err(error(
            "cloud_audio",
            "Managed transcription requires a WAV recording up to five minutes",
        ));
    }
    post_wav(id, audio, managed_language(language)?, access().await?).await
}

fn managed_language(language: Option<String>) -> Result<String> {
    let language = language.unwrap_or_else(|| "auto".to_string());
    if !matches!(language.as_str(), "auto" | "en" | "hi") {
        return Err(error(
            "cloud_language",
            "Unsupported managed transcription language",
        ));
    }
    Ok(language)
}

// Bind the paid upload to the verified account. Credentials never cross the webview.
pub(crate) struct MeetingUpload(String);

impl MeetingUpload {
    pub(crate) async fn prepare(account_id: &str, remaining_ms: u64) -> Result<Self> {
        let token = access().await?;
        let account = read_as("/v1/me", &token).await?;
        if account["id"].as_str() != Some(account_id) || account["status"] != "active" {
            return Err(error(
                "account_changed",
                "Sign in with the original Vaak account.",
            ));
        }
        let wallet = read_as("/v1/wallet", &token).await?;
        validate_meeting_wallet(&wallet, remaining_ms)?;
        Ok(Self(token))
    }

    pub(crate) async fn send(self, id: &str, audio: Vec<u8>) -> Result<Value> {
        request_id(id)?;
        if !(46..=9_600_044).contains(&audio.len()) {
            return Err(error("cloud_audio", "Invalid meeting audio length."));
        }
        post_wav(id, audio, "auto".into(), self.0).await
    }
}

fn validate_meeting_wallet(wallet: &Value, remaining_ms: u64) -> Result<()> {
    if wallet["batchEligible"] != true {
        return Err(error(
            "batch_unavailable",
            "Managed meeting transcription is unavailable for this account.",
        ));
    }
    if remaining_ms == 0 || wallet["availableMs"].as_u64().unwrap_or(0) < remaining_ms {
        return Err(error(
            "insufficient_credits",
            "Not enough credits for the remaining audio.",
        ));
    }
    Ok(())
}

async fn post_wav(id: &str, audio: Vec<u8>, language: String, token: String) -> Result<Value> {
    // Exactly one billable POST. A lost response is recovered only by GET on this persisted UUID.
    let response = client()?
        .post(format!("{}/v1/transcriptions", base()?))
        .query(&[("language", language)])
        .bearer_auth(&token)
        .header("Content-Type", "audio/wav")
        .header("Idempotency-Key", id)
        .body(audio)
        .send()
        .await;
    match response {
        Ok(response) if response.status() == 202 => poll(id).await,
        Ok(response) if response.status() == 409 => match decode(response).await {
            Err(e) if e.code == "request_in_progress" => poll(id).await,
            other => other,
        },
        Ok(response) => match decode_authenticated(response, &token).await {
            Err(e) if recover_by_polling(&e.code) => poll(id).await,
            other => other,
        },
        Err(_) => poll(id).await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_and_batch_accept_the_same_language_hints() {
        for (input, expected) in [
            (json!({"action":"start"}), "auto"),
            (json!({"action":"start","language":"hi"}), "hi"),
        ] {
            let LiveAction::Start { language } = serde_json::from_value(input).unwrap() else {
                panic!()
            };
            assert_eq!(managed_language(language).unwrap(), expected);
        }
        assert!(managed_language(Some("hinglish".into())).is_err());
    }

    #[test]
    fn meeting_upload_needs_batch_access_and_the_full_remaining_balance() {
        let mut wallet = json!({"availableMs":60000, "liveEligible":true});
        assert!(validate_meeting_wallet(&wallet, 60000).is_err());
        wallet["batchEligible"] = json!(true);
        wallet["liveEligible"] = json!(false);
        assert!(validate_meeting_wallet(&wallet, 60000).is_ok());
        assert!(validate_meeting_wallet(&wallet, 61000).is_err());
        assert!(validate_meeting_wallet(&wallet, 0).is_err());
    }

    #[test]
    fn only_a_definitively_rejected_refresh_retires_the_same_credential() {
        let credential =
            keyring::Entry::new_with_credential(Box::new(keyring::mock::MockCredential::default()));
        credential.set_password("saved").unwrap();
        for (code, attempted) in [("cloud_network", "saved"), ("invalid_session", "old")] {
            assert!(finish_refresh(&credential, attempted, Err(error(code, ""))).is_err());
            assert_eq!(credential.get_password().unwrap(), "saved");
        }
        let rejected = Err(error("invalid_session", ""));
        assert!(finish_refresh(&credential, "saved", rejected).is_err());
        assert!(matches!(
            credential.get_password(),
            Err(keyring::Error::NoEntry)
        ));
    }

    #[test]
    fn a_late_401_cannot_discard_a_newer_login() {
        tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap()
            .block_on(async {
                *SESSION.lock().await = Some(Session {
                    access: "current".into(),
                    expires: Instant::now() + Duration::from_secs(60),
                });
                for token in ["older", "current"] {
                    let response = tauri::http::Response::builder()
                        .status(401)
                        .body(r#"{"error":{"code":"invalid_session"}}"#)
                        .unwrap();
                    let err = decode_authenticated(response.into(), token)
                        .await
                        .unwrap_err();
                    assert_eq!(err.code, "invalid_session");
                    assert_eq!(SESSION.lock().await.is_some(), token == "older");
                }
            });
    }

    #[test]
    fn cancelling_upload_during_rotation_does_not_lose_the_new_session() {
        static STORE: Mutex<Option<Session>> = Mutex::const_new(None);
        tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap()
            .block_on(async {
                let (rotated, server) = tokio::sync::oneshot::channel();
                let (release, delayed_response) = tokio::sync::oneshot::channel();
                let upload = tokio::spawn(access_with(&STORE, async move {
                    rotated.send(()).unwrap();
                    delayed_response.await.unwrap();
                    Ok(Session {
                        access: "new-access".into(),
                        expires: Instant::now() + Duration::from_secs(60),
                    })
                }));
                server.await.unwrap();
                upload.abort();
                assert!(upload.await.unwrap_err().is_cancelled());
                assert!(
                    release.send(()).is_ok(),
                    "refresh was cancelled with the upload"
                );
                let next = access_with(&STORE, async { panic!("replayed refresh token") }).await;
                assert_eq!(next.unwrap(), "new-access");
            });
    }

    #[test]
    fn only_explicit_finish_ends_the_live_body_cleanly() {
        use futures_util::{pin_mut, StreamExt};
        tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap()
            .block_on(async {
                for finished in [true, false] {
                    let (sender, receiver) = mpsc::channel(2);
                    sender.send(Some(vec![1, 2])).await.unwrap();
                    if finished {
                        sender.send(None).await.unwrap();
                    }
                    drop(sender);
                    let body = live_audio_stream(receiver);
                    pin_mut!(body);
                    assert_eq!(body.next().await.unwrap().unwrap(), [1, 2]);
                    if !finished {
                        assert_eq!(
                            body.next().await.unwrap().unwrap_err().kind(),
                            std::io::ErrorKind::UnexpectedEof,
                        );
                    }
                    assert!(body.next().await.is_none());
                }
            });
    }

    #[test]
    fn expired_cached_access_is_not_used_for_logout_revocation() {
        let expires = Instant::now() + Duration::from_secs(60);
        let session = Some(Session {
            access: "cached-access".to_string(),
            expires,
        });
        assert_eq!(
            cached_access(&session, expires - Duration::from_secs(1)),
            Some("cached-access".to_string())
        );
        assert_eq!(cached_access(&session, expires), None);
        assert_eq!(
            cached_access(&session, expires + Duration::from_secs(1)),
            None
        );
    }
    #[test]
    fn logout_holds_refresh_guard_through_keychain_deletion_and_remote_revocation() {
        use std::sync::atomic::{AtomicBool, Ordering};
        tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap()
            .block_on(async {
                let store = Mutex::new(Some(Session {
                    access: "old-access".to_string(),
                    expires: Instant::now(),
                }));
                let credential_present = AtomicBool::new(true);
                let refresh_attempted = AtomicBool::new(false);
                let store = &store;
                let credential_present = &credential_present;
                let refresh_attempted = &refresh_attempted;
                let logout = clear_session(store, |current| async move {
                    assert!(current.is_some());
                    // Simulate refresh starting between the keychain read and delete.
                    assert!(credential_present.load(Ordering::SeqCst));
                    tokio::task::yield_now().await;
                    assert!(refresh_attempted.load(Ordering::SeqCst));
                    assert!(store.try_lock().is_err());
                    credential_present.store(false, Ordering::SeqCst);
                    // Remote revocation awaits must remain inside the same critical section.
                    tokio::task::yield_now().await;
                    assert!(store.try_lock().is_err());
                    Ok(())
                });
                let refresh = async {
                    refresh_attempted.store(true, Ordering::SeqCst);
                    let mut session = store.lock().await;
                    if credential_present.load(Ordering::SeqCst) {
                        *session = Some(Session {
                            access: "resurrected-access".to_string(),
                            expires: Instant::now(),
                        });
                    }
                };
                let (result, ()) = futures_util::future::join(logout, refresh).await;
                result.unwrap();
                assert!(store.lock().await.is_none());
                assert!(!credential_present.load(Ordering::SeqCst));
            });
    }
    #[test]
    fn managed_readiness_needs_account_and_credits_instead_of_a_byok_key() {
        let account = json!({"id":"user-one","status":"active"});
        let wallet = json!({"availableMs":1000});
        let status = managed_status(true, &account, &wallet);
        assert!(status.configured && status.config_complete);
        for unavailable in [
            json!({"availableMs":0}),
            json!({"availableMs":999,"liveEligible":true}),
            json!({"availableMs":1000,"liveEligible":false}),
        ] {
            assert!(!managed_status(true, &account, &unavailable).config_complete);
        }
        assert!(!managed_status(true, &Value::Null, &wallet).configured);
        assert!(!managed_status(false, &account, &wallet).configured);
    }
    #[test]
    fn lost_post_body_recovers_by_get_but_api_errors_never_retry() {
        assert!(recover_by_polling("cloud_network"));
        for code in [
            "idempotency_conflict",
            "insufficient_credits",
            "invalid_audio",
            "provider_failure",
        ] {
            assert!(!recover_by_polling(code));
        }
    }
    #[test]
    fn credential_destination_is_build_time_https_or_debug_loopback_only() {
        assert!(validate_base("https://api.vaak.dev", false).is_ok());
        for bad in [
            "http://api.vaak.dev",
            "https://user:pass@api.vaak.dev",
            "https://api.vaak.dev/?token=x",
            "https://api.vaak.dev/#x",
        ] {
            assert!(validate_base(bad, false).is_err());
        }
        assert!(validate_base("http://127.0.0.1:8000", true).is_ok());
        assert!(validate_base("http://127.0.0.1:8000", false).is_err());
    }
    #[test]
    fn browser_login_requires_hosted_supabase_auth_origin() {
        assert!(validate_authorization_url(
            "https://project.supabase.co/auth/v1/authorize?provider=google"
        )
        .is_ok());
        for bad in [
            "http://project.supabase.co/auth/v1/authorize",
            "https://project.supabase.co.evil.test/auth/v1/authorize",
            "https://evil-supabase.co/auth/v1/authorize",
            "https://user:pass@project.supabase.co/auth/v1/authorize",
            "https://project.supabase.co:444/auth/v1/authorize",
            "https://project.supabase.co/rest/v1",
            "https://project.supabase.co/auth/v1/authorize#secret",
        ] {
            assert!(validate_authorization_url(bad).is_err(), "{bad}");
        }
    }
    #[test]
    fn callback_requires_exact_path_state_flow_and_single_code() {
        assert_eq!(
            parse_callback("/callback?flowId=f&state=s&handoffCode=c", "f", "s").unwrap(),
            "c"
        );
        for bad in [
            "/other?flowId=f&state=s&handoffCode=c",
            "/callback?flowId=f&state=wrong&handoffCode=c",
            "/callback?flowId=f&state=s&handoffCode=c&handoffCode=d",
        ] {
            assert!(parse_callback(bad, "f", "s").is_err());
        }
    }
}
