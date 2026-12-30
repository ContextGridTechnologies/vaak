//! Local speech. The renderer supplies catalog IDs, never executable paths or download URLs.
use crate::providers::{errors::ProviderError, ProviderStatus, TranscriptResult};
use crate::storage::LocalSettingsStore;
use ring::digest::{Context, SHA256};
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tauri::{Emitter, Manager, State, WebviewWindow};
use tokio::{io::AsyncWriteExt, sync::Mutex};

pub(crate) mod speakers;
pub(crate) mod tiny;

type Result<T> = std::result::Result<T, ProviderError>;
fn error(msg: impl Into<String>) -> ProviderError {
    ProviderError::new("device_speech", msg)
}
fn disk(e: std::io::Error) -> ProviderError {
    error(format!("Local model storage: {e}"))
}
const REV: &str = "5359861c739e955e79d9a303bcbc70fb988958b1";
const RUNTIME: Asset = Asset(
    "whisper-b5907.zip",
    9168428,
    "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b",
);
struct Asset(&'static str, u64, &'static str);
const MODELS: [Asset; 4] = [
    Asset(
        "tiny",
        77691713,
        "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21",
    ),
    Asset(
        "base",
        147951465,
        "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
    ),
    Asset(
        "small-q5_1",
        190085487,
        "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",
    ),
    Asset(
        "large-v3-turbo-q5_0",
        574041195,
        "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
    ),
];
const DIRECT: bool = cfg!(all(windows, target_arch = "x86_64"));
static DOWNLOAD: Mutex<()> = Mutex::const_new(());
static INFERENCE: Mutex<()> = Mutex::const_new(());
static CANCEL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
fn asset(id: &str) -> Result<&'static Asset> {
    MODELS
        .iter()
        .find(|a| a.0 == id)
        .ok_or_else(|| error("Choose a supported Whisper model."))
}
fn root(window: &WebviewWindow) -> Result<PathBuf> {
    window
        .path()
        .app_local_data_dir()
        .map(|p| p.join("SpeechModels"))
        .map_err(|_| error("Model directory unavailable."))
}
fn guard(w: &WebviewWindow, cmd: &str) -> Result<()> {
    crate::commands::ensure_command_allowed_for_window(cmd, w.label())
}
impl Asset {
    fn path(&self, dir: &Path) -> PathBuf {
        if self.0 == RUNTIME.0 || self.0.ends_with(".gz") || speakers::release(self.0).is_some() {
            dir.join(self.0)
        } else {
            dir.join(format!("ggml-{}.bin", self.0))
        }
    }
    fn present(&self, dir: &Path) -> bool {
        self.path(dir)
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() == self.1)
    }
    fn verified(&self, dir: &Path) -> bool {
        self.present(dir) && matches!(digest(&self.path(dir)),Ok(hash) if hash==self.2)
    }
}
fn digest(p: &Path) -> Result<String> {
    let mut hash = Context::new(&SHA256);
    let mut file = fs::File::open(p).map_err(disk)?;
    let mut buffer = vec![0; 128 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(disk)?;
        if read == 0 {
            break;
        }
        hash.update(&buffer[..read]);
    }
    Ok(hex(hash.finish()))
}
fn hex(hash: ring::digest::Digest) -> String {
    hash.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

#[tauri::command]
pub fn device_models(
    window: WebviewWindow,
    settings: State<'_, LocalSettingsStore>,
) -> Result<Value> {
    guard(&window, "device_models")?;
    let dir = root(&window)?;
    let mut models: Vec<_> = MODELS
        .iter()
        .map(|m| json!({"id":m.0,"bytes":m.1,"ready":m.present(&dir)&&RUNTIME.present(&dir)}))
        .collect();
    let shared = tiny::shared_bytes(&dir);
    let tested = settings.tested_tinyasr()?;
    models.extend(tiny::PACKS.iter().map(|p| {
        json!({
            "id":p.id, "languages":p.languages, "bytes":p.file.1, "runtimeBytes":shared,
            "ready":shared == 0 && p.file.present(&dir), "tested":tested.iter().any(|id|id == p.id)
        })
    }));
    Ok(
        json!({"direct":DIRECT, "preferredLanguage": settings.system_settings()?.dictation_language,"speakerBytes":speakers::Engine::Standard.remaining(&dir),"titanetBytes":speakers::Engine::Titanet.remaining(&dir),"models":models,"selected":settings.device_model()?,"runtimeBytes":if RUNTIME.present(&dir){0}else{RUNTIME.1}}),
    )
}
async fn fetch(dir: &Path, a: &Asset, progress: &impl Fn(u64)) -> Result<()> {
    if a.verified(dir) {
        progress(a.1);
        return Ok(());
    }
    let path = a.path(dir);
    let part = path.with_extension("part");
    let url = if a.0.ends_with(".gz") {
        tiny::url(a.0)
    } else if let Some(tag) = speakers::release(a.0) {
        format!(
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/{tag}/{}",
            a.0
        )
    } else if a.0 == RUNTIME.0 {
        "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip"
            .to_string()
    } else {
        format!(
            "https://huggingface.co/ggerganov/whisper.cpp/resolve/{REV}/ggml-{}.bin",
            a.0
        )
    };
    let mut offset = match part.symlink_metadata() {
        Ok(m) if !m.is_file() => return Err(error("Invalid partial model file.")),
        Ok(m) if m.len() < a.1 => m.len(),
        _ => 0,
    };
    let client = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|_| error("Download unavailable."))?;
    let mut req = client.get(url);
    if offset > 0 {
        req = req.header("Range", format!("bytes={offset}-"))
    }
    let mut response = req.send().await.map_err(|e| {
        error(format!(
            "Cannot reach {}. Check your connection and retry.",
            if e.is_connect() {
                "the download host"
            } else {
                "the model file"
            }
        ))
    })?;
    if response.status() == reqwest::StatusCode::OK {
        offset = 0
    } else if response.status() != reqwest::StatusCode::PARTIAL_CONTENT
        || !response
            .headers()
            .get("content-range")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.starts_with(&format!("bytes {offset}-")))
    {
        return Err(error(format!(
            "Download failed ({}). Retry later.",
            response.status()
        )));
    }
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(offset == 0)
        .append(offset > 0)
        .open(&part)
        .map_err(disk)?;
    let mut last = 0;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| error("Download interrupted. Retry to resume."))?
    {
        if CANCEL.load(std::sync::atomic::Ordering::Relaxed) {
            return Err(error("Download paused. Retry to resume."));
        }
        offset += chunk.len() as u64;
        if offset > a.1 {
            return Err(error("Unexpected file size."));
        }
        file.write_all(&chunk).map_err(disk)?;
        if offset - last >= 512 * 1024 {
            progress(offset);
            last = offset
        }
    }
    file.sync_all().map_err(disk)?;
    drop(file);
    if offset != a.1 {
        return Err(error("Incomplete download. Retry to resume."));
    }
    if digest(&part)? != a.2 {
        let _ = fs::remove_file(part);
        return Err(error("File verification failed. Download again."));
    }
    fs::rename(part, path).map_err(disk)?;
    progress(a.1);
    Ok(())
}
async fn install(dir: &Path, model: &str, progress: impl Fn(u64)) -> Result<()> {
    let _guard = DOWNLOAD
        .try_lock()
        .map_err(|_| error("A download is already running."))?;
    CANCEL.store(false, std::sync::atomic::Ordering::Relaxed);
    if !DIRECT {
        return Err(error("Direct download requires Windows x64."));
    }
    if let Some(engine) = speakers::Engine::from_download(model) {
        return speakers::download(dir, engine, progress).await;
    }
    fs::create_dir_all(dir).map_err(disk)?;
    if let Some(pack) = tiny::pack(model) {
        return pack.download(dir, progress).await;
    }
    let m = asset(model)?;
    fetch(dir, &RUNTIME, &progress).await?;
    fetch(dir, m, &|bytes| progress(bytes + RUNTIME.1)).await
}
#[tauri::command]
pub async fn device_download(
    window: WebviewWindow,
    model: String,
    events: tauri::ipc::Channel<u32>,
) -> Result<()> {
    guard(&window, "device_download")?;
    let total = if speakers::Engine::from_download(&model).is_some() {
        100
    } else if let Some(pack) = tiny::pack(&model) {
        pack.bytes()
    } else {
        asset(&model)?.1 + RUNTIME.1
    };
    install(&root(&window)?, &model, |n| {
        let _ = events.send((n * 100 / total) as u32);
    })
    .await
}
#[tauri::command]
pub fn device_pause(window: WebviewWindow) -> Result<()> {
    guard(&window, "device_pause")?;
    CANCEL.store(true, std::sync::atomic::Ordering::Relaxed);
    Ok(())
}

// Extract only the CLI and CPU libraries from verified bytes into a private per-run directory.
struct Worker(PathBuf);
impl Drop for Worker {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn worker(dir: &Path, m: &Asset) -> Result<Worker> {
    if !m.verified(dir) {
        return Err(error(
            "Missing or changed speech model. Download again in Settings.",
        ));
    }
    if !RUNTIME.present(dir) {
        return Err(error("Download the Whisper runtime in Settings."));
    }
    let bytes = fs::read(RUNTIME.path(dir)).map_err(disk)?;
    if hex(ring::digest::digest(&SHA256, &bytes)) != RUNTIME.2 {
        return Err(error("Whisper runtime changed. Download again."));
    }
    let path = dir.join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&path).map_err(disk)?;
    let w = Worker(path);
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes))
        .map_err(|_| error("Invalid runtime archive."))?;
    for i in 0..zip.len() {
        let mut entry = zip
            .by_index(i)
            .map_err(|_| error("Invalid runtime file."))?;
        let Some(name) = entry.name().strip_prefix("Release/").map(str::to_owned) else {
            continue;
        };
        if matches!(
            name.as_str(),
            "whisper-cli.exe" | "whisper.dll" | "ggml.dll" | "ggml-base.dll"
        ) || (name.starts_with("ggml-cpu-")
            && name.ends_with(".dll")
            && !name.contains(['/', '\\']))
        {
            std::io::copy(
                &mut entry,
                &mut fs::File::create_new(w.0.join(name)).map_err(disk)?,
            )
            .map_err(disk)?;
        }
    }
    Ok(w)
}
async fn whisper(dir: &Path, model: &str, wav: &[u8], language: &str) -> Result<String> {
    let m = asset(model)?;
    let workdir = dir.to_owned();
    let w = tauri::async_runtime::spawn_blocking(move || worker(&workdir, m))
        .await
        .map_err(|_| error("Whisper preparation failed."))??;
    let mut cmd = tokio::process::Command::new(w.0.join("whisper-cli.exe"));
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd
        .current_dir(&w.0)
        .arg("-m")
        .arg(m.path(dir))
        .args([
            "-l", language, "-nt", "-np", "-ng", "-otxt", "-of", "-", "-f", "-",
        ])
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| error("Could not start the Whisper CPU runtime."))?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| error("Cannot open speech input."))?;
    let output = tokio::time::timeout(Duration::from_secs(300), async move {
        stdin.write_all(wav).await?;
        drop(stdin);
        child.wait_with_output().await
    })
    .await
    .map_err(|_| error("Whisper timed out."))?
    .map_err(|_| error("Whisper stopped while reading audio."))?;
    if !output.status.success() {
        return Err(error(format!(
            "Whisper failed ({}). Check the model or try Tiny.",
            output.status
        )));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

const OLLAMA: &str = "http://127.0.0.1:11434";
fn ollama_client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|_| error("Cannot initialize Ollama."))
}
async fn request(req: reqwest::RequestBuilder) -> Result<Value> {
    let r = req.send().await.map_err(|_| {
        error("Ollama did not respond. Start Ollama and retry, or use a direct download.")
    })?;
    if !r.status().is_success() {
        return Err(error(format!(
            "Ollama returned {}. Check the version and audio model.",
            r.status()
        )));
    }
    r.json()
        .await
        .map_err(|_| error("Unexpected response from Ollama."))
}
fn local_only(v: &Value) -> bool {
    ["remote_host", "remote_model"]
        .iter()
        .all(|k| v.get(k).is_none_or(|x| x.as_str() == Some("")))
}
async fn check_ollama(host: &str, client: &reqwest::Client) -> Result<()> {
    let status = request(client.get(format!("{host}/api/status"))).await?;
    if status["cloud"]["disabled"] != true {
        return Err(error("Local mode requires Ollama cloud disabled. Set OLLAMA_NO_CLOUD=1 and restart Ollama, or choose a direct download."));
    }
    Ok(())
}
fn allowed_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 200
        && !name.to_ascii_lowercase().contains("cloud")
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"./:_-".contains(&b))
}
async fn audio_capable(host: &str, client: &reqwest::Client, name: &str) -> Result<bool> {
    if !allowed_name(name) {
        return Ok(false);
    }
    let info = request(
        client
            .post(format!("{host}/api/show"))
            .json(&json!({"model":name})),
    )
    .await?;
    Ok(local_only(&info)
        && info["capabilities"]
            .as_array()
            .is_some_and(|caps| caps.iter().any(|c| c == "audio" || c == "transcription")))
}
async fn list_ollama(host: &str) -> Result<Value> {
    let client = ollama_client()?;
    let version = request(client.get(format!("{host}/api/version"))).await?;
    check_ollama(host, &client).await?;
    let tags = request(client.get(format!("{host}/api/tags"))).await?;
    let mut names = vec![];
    let mut lookup_error = None;
    for row in tags["models"]
        .as_array()
        .ok_or_else(|| error("Missing Ollama model list."))?
    {
        let Some(name) = row["name"].as_str() else {
            continue;
        };
        if !local_only(row) {
            continue;
        }
        match audio_capable(host, &client, name).await {
            Ok(true) => names.push(name),
            Ok(false) => {}
            Err(err) => lookup_error = Some(err),
        }
    }
    // Keep verified models usable, but don't present a failed lookup as an empty installation.
    if names.is_empty() {
        if let Some(err) = lookup_error {
            return Err(err);
        }
    }
    Ok(json!({"version":version["version"],"models":names}))
}
#[tauri::command]
pub async fn device_ollama(window: WebviewWindow) -> Result<Value> {
    guard(&window, "device_ollama")?;
    list_ollama(OLLAMA).await
}
async fn ollama(host: &str, name: &str, wav: Vec<u8>, language: &str) -> Result<String> {
    let client = ollama_client()?;
    check_ollama(host, &client).await?;
    if !audio_capable(host, &client, name).await? {
        return Err(error("Select an installed, local Ollama audio model."));
    }
    let file = reqwest::multipart::Part::bytes(wav)
        .file_name("clip.wav")
        .mime_str("audio/wav")
        .map_err(|_| error("Invalid audio."))?;
    let form = reqwest::multipart::Form::new()
        .text("model", name.to_owned())
        .part("file", file);
    let form = if language == "auto" {
        form
    } else {
        form.text("language", language.to_owned())
    };
    let response = request(
        client
            .post(format!("{host}/v1/audio/transcriptions"))
            .timeout(Duration::from_secs(300))
            .multipart(form),
    )
    .await?;
    response["text"]
        .as_str()
        .map(|s| s.trim().to_owned())
        .ok_or_else(|| error("Ollama returned no transcript."))
}
pub fn selected(settings: &LocalSettingsStore) -> Result<String> {
    settings
        .device_model()?
        .ok_or_else(|| error("Select and test a model under Speech settings first."))
}
pub async fn status(w: &WebviewWindow, settings: &LocalSettingsStore) -> Result<ProviderStatus> {
    let dir = root(w)?;
    let ready = match settings.device_model()? {
        Some(id) if id.starts_with("ollama/") => {
            let c = ollama_client()?;
            check_ollama(OLLAMA, &c).await?;
            audio_capable(OLLAMA, &c, &id[7..]).await?
        }
        Some(id) => {
            DIRECT
                && match tiny::pack(&id) {
                    Some(pack) => pack.ready(&dir),
                    None => asset(&id)?.present(&dir) && RUNTIME.present(&dir),
                }
        }
        None => false,
    };
    Ok(ProviderStatus {
        provider_id: "device".into(),
        configured: ready,
        config_complete: ready,
    })
}
#[cfg(test)]
pub async fn run(dir: &Path, model: &str, wav: Vec<u8>) -> Result<String> {
    run_with_language(dir, model, wav, "auto").await
}

pub(crate) async fn run_with_language(
    dir: &Path,
    model: &str,
    wav: Vec<u8>,
    language: &str,
) -> Result<String> {
    run_routed(dir, &mut model.to_owned(), wav, language, vec![], false).await
}

async fn run_routed(
    dir: &Path,
    model: &mut String,
    wav: Vec<u8>,
    language: &str,
    packs: Vec<&'static tiny::Pack>,
    verify: bool,
) -> Result<String> {
    if wav.len() <= 44
        || wav.len() % 2 != 0
        || wav.len() > 64 * 1024 * 1024
        || &wav[..4] != b"RIFF"
        || &wav[8..16] != b"WAVEfmt "
        || wav[20..28] != [1, 0, 1, 0, 128, 62, 0, 0]
        || &wav[34..40] != b"\x10\x00data"
        || u32::from_le_bytes(wav[40..44].try_into().unwrap()) as usize != wav.len() - 44
    {
        return Err(error("Expected 16 kHz mono PCM16 WAV audio."));
    }
    if wav[44..]
        .chunks_exact(2)
        .all(|b| i16::from_le_bytes([b[0], b[1]]).unsigned_abs() < 32)
    {
        if verify {
            return Err(error("The speech test sample is silent."));
        }
        return Ok(String::new());
    }
    let _job = INFERENCE.lock().await;
    if let Some(pack) = tiny::pack(model) {
        let (used, text) = tiny::recognize(dir, pack, wav, language, packs, verify).await?;
        *model = used;
        return Ok(text);
    }
    if let Some(name) = model.strip_prefix("ollama/") {
        ollama(OLLAMA, name, wav, language).await
    } else if DIRECT {
        whisper(dir, model, &wav, language).await
    } else {
        Err(error("Direct Whisper requires Windows x64."))
    }
}
pub async fn transcribe(
    w: &WebviewWindow,
    model: String,
    wav: Vec<u8>,
) -> Result<TranscriptResult> {
    transcribe_with_language(w, model, wav, "auto", vec![]).await
}

pub(crate) fn active_packs(
    w: &WebviewWindow,
    settings: &LocalSettingsStore,
    selected: &str,
) -> Result<Vec<&'static tiny::Pack>> {
    if tiny::pack(selected).is_none() {
        return Ok(vec![]);
    }
    Ok(tiny::available(
        &root(w)?,
        selected,
        &settings.tested_tinyasr()?,
    ))
}

pub(crate) async fn transcribe_with_language(
    w: &WebviewWindow,
    mut model: String,
    wav: Vec<u8>,
    language: &str,
    packs: Vec<&'static tiny::Pack>,
) -> Result<TranscriptResult> {
    let text = run_routed(&root(w)?, &mut model, wav, language, packs, false).await?;
    Ok(TranscriptResult {
        provider_id: "device".into(),
        model,
        text,
        duration_ms: None,
        provider_request_started_at: None,
        provider_response_received_at: None,
        provider_events: vec![],
    })
}
fn check_sample(text: &str) -> Result<()> {
    let lower = text.to_lowercase();
    if [
        "confused",
        "complaint",
        "wizard",
        "vanished",
        "curtain",
        "left",
    ]
    .iter()
    .filter(|word| lower.contains(**word))
    .count()
        < 4
    {
        return Err(error(
            "The sample speech was not recognized. Try another model.",
        ));
    }
    Ok(())
}
#[tauri::command]
pub async fn device_test_and_use(
    window: WebviewWindow,
    settings: State<'_, LocalSettingsStore>,
    model: String,
    audio_bytes: Vec<u8>,
    test_only: Option<bool>,
) -> Result<String> {
    guard(&window, "device_test_and_use")?;
    let pack = tiny::pack(&model);
    // The bundled fixture is English. For other packs check the weights, language
    // table and decoder execution, without claiming to measure recognition quality.
    let language = match pack {
        Some(p) if p.languages.contains(&"en") => "en",
        Some(p) => p.languages[0],
        None => "auto",
    };
    let mut text = run_routed(
        &root(&window)?,
        &mut model.clone(),
        audio_bytes,
        language,
        vec![],
        true,
    )
    .await?;
    if pack.is_none() || language == "en" {
        check_sample(&text)?;
    } else {
        text.clear();
    }
    // Meetings may verify the bundled sample without changing dictation.
    if test_only == Some(true) {
        return Ok(text);
    }
    settings.activate_device(&model)?;
    let _ = window
        .app_handle()
        .emit("vaak://speech-provider-changed", "device");
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ollama_filters_models_and_checks_cloud_before_every_upload() {
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let host = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let offline = json!({"cloud":{"disabled":true}});
            let audio = json!({"capabilities":["audio"]});
            for (path, body) in [
                ("GET /api/version", json!({"version":"test"})),
                ("GET /api/status", offline.clone()),
                (
                    "GET /api/tags",
                    json!({"models":[{"name":"removed"},{"name":"gemma4:e2b"},{"name":"text"},{"name":"alias","remote_host":"remote"}]}),
                ),
                // A tag may disappear between listing and inspection.
                ("POST /api/show", json!({"error":"model not found"})),
                ("POST /api/show", audio.clone()),
                ("POST /api/show", json!({"capabilities":["completion"]})),
                ("GET /api/status", offline),
                ("POST /api/show", audio),
                ("POST /v1/audio/transcriptions", json!({"text":"hello"})),
                ("GET /api/status", json!({"cloud":{"disabled":false}})),
            ] {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(4)))
                    .unwrap();
                let mut data = Vec::new();
                let mut buf = [0u8; 2048];
                loop {
                    let n = socket.read(&mut buf).unwrap();
                    assert!(n > 0);
                    data.extend_from_slice(&buf[..n]);
                    let s = String::from_utf8_lossy(&data);
                    if let Some((headers, body)) = s.split_once("\r\n\r\n") {
                        let len = headers
                            .lines()
                            .find_map(|line| {
                                line.to_lowercase()
                                    .strip_prefix("content-length: ")?
                                    .parse::<usize>()
                                    .ok()
                            })
                            .unwrap_or(0);
                        if body.len() >= len {
                            break;
                        }
                    }
                }
                let request = String::from_utf8_lossy(&data);
                assert!(request.starts_with(path));
                if path.contains("/v1/") {
                    assert!(
                        request.contains("audio/wav")
                            && request.contains("gemma4:e2b")
                            && request.contains("RIFF")
                            && request.contains("name=\"language\"")
                            && request.contains("\r\n\r\nhi\r\n")
                    )
                }
                let status = if body.get("error").is_some() {
                    "404 Not Found"
                } else {
                    "200 OK"
                };
                let body = body.to_string();
                write!(socket, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{}", body.len(), body).unwrap();
            }
        });
        tauri::async_runtime::block_on(async {
            assert_eq!(
                list_ollama(&host).await.unwrap()["models"],
                json!(["gemma4:e2b"])
            );
            assert_eq!(
                ollama(&host, "gemma4:e2b", b"RIFF".to_vec(), "hi")
                    .await
                    .unwrap(),
                "hello"
            );
            assert!(ollama(&host, "gemma4:e2b", vec![], "auto")
                .await
                .unwrap_err()
                .message
                .contains("cloud disabled"));
        });
        server.join().unwrap();
    }
    #[test]
    #[ignore = "requires Ollama running locally with cloud disabled, no audio is sent"]
    fn ollama_local_inventory() {
        let data = tauri::async_runtime::block_on(list_ollama(OLLAMA)).unwrap();
        let names = data["models"].as_array().unwrap();
        assert!(names
            .iter()
            .all(|name| name.as_str().is_some_and(allowed_name)));
        println!(
            "Ollama {}: {} local audio models",
            data["version"],
            names.len()
        );
    }

    #[test]
    fn rejects_remote_and_untrusted_names() {
        assert!(asset("../tiny").is_err());
        assert!(asset("tiny").is_ok());
        assert!(!allowed_name("gemma4:cloud"));
        assert!(!local_only(&json!({"remote_host":"upstream"})));
        assert!(!local_only(&json!({"remote_model":"cloud/model"})));
        assert!(check_sample("random transcript").is_err());
    }
    #[test]
    #[ignore = "requires explicit VAAK_SPEECH_QA directory with fixture.wav and optional download"]
    fn tiny_smoke() {
        let dir = PathBuf::from(std::env::var_os("VAAK_SPEECH_QA").unwrap());
        tauri::async_runtime::block_on(async {
            if std::env::var_os("VAAK_SPEECH_INSTALL").is_some() {
                install(&dir, "tiny", |_| {}).await.unwrap();
                LocalSettingsStore::new(dir.join("config"))
                    .activate_device("tiny")
                    .unwrap();
            }
            let store = LocalSettingsStore::new(dir.join("config"));
            assert_eq!(
                store
                    .selected_speech_provider_or_migrate(|| panic!("no API key"))
                    .unwrap(),
                "device"
            );
            let id = selected(&store).unwrap();
            let wav = fs::read(dir.join("fixture.wav")).unwrap();
            let meeting = crate::meetings::fixture_window(&dir, &wav);
            assert_eq!(meeting, wav);
            let started = std::time::Instant::now();
            let result = run(&dir, &id, meeting).await.unwrap();
            println!("{id} {:?}: {result}", started.elapsed());
            check_sample(&result).unwrap();
        })
    }
}
