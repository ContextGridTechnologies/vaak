//! Optional paired extension. Only an explicit click in a joined tab creates a ticket.
//! Ordinary web origins, other PCs and replayed handshakes cannot submit microphone requests.
use super::{meet_tab::Tab, MeetBrowser, Native, Recorder};
use base64::{engine::general_purpose::STANDARD, Engine};
use ring::hmac;
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};
use tokio_tungstenite::tungstenite::{
    accept_hdr_with_config,
    handshake::server::{Request, Response},
    http::Response as HttpResponse,
    protocol::WebSocketConfig,
    Message, WebSocket,
};
use uuid::Uuid;

const SOURCES: &[(&str, &str)] = &[
    (
        "manifest.json",
        include_str!("../../../../meetings-extension/manifest.json"),
    ),
    (
        "worker.js",
        include_str!("../../../../meetings-extension/worker.js"),
    ),
    (
        "capture.html",
        include_str!("../../../../meetings-extension/capture.html"),
    ),
    (
        "capture.js",
        include_str!("../../../../meetings-extension/capture.js"),
    ),
    (
        "tab-audio.js",
        include_str!("../../../../meetings-extension/tab-audio.js"),
    ),
    (
        "pcm.js",
        include_str!("../../../../meetings-extension/pcm.js"),
    ),
];

#[derive(Serialize, Deserialize)]
struct Pair {
    port: u16,
    key: String,
}

struct Ticket {
    id: String,
    browser: MeetBrowser,
    at: Instant,
    tab: Tab,
}

#[derive(Default)]
pub(super) struct Bridge {
    running: Mutex<Option<Uuid>>,
    pending: Mutex<Option<Ticket>>,
}

impl Bridge {
    pub(super) fn enabled(&self) -> bool {
        self.running.lock().unwrap().is_some()
    }

    pub(super) fn take(&self, id: &str, browser: Option<MeetBrowser>) -> Result<Tab, String> {
        let mut pending = self.pending.lock().unwrap();
        if pending.as_ref().is_some_and(|t| {
            t.id == id && Some(t.browser) == browser && t.at.elapsed() < Duration::from_secs(6)
        }) {
            return Ok(pending.take().unwrap().tab);
        }
        Err("That browser request expired. Click Vaak in your Meet tab again.".into())
    }
}

fn files(app: &AppHandle) -> Native<(PathBuf, PathBuf)> {
    let root = app.path().app_local_data_dir()?;
    Ok((
        root.join("Vaak Meetings extension"),
        root.join("meet-extension.json"),
    ))
}

fn install(dir: &Path, pair: &Pair) -> Native<()> {
    fs::create_dir_all(dir)?;
    if dir.symlink_metadata()?.file_type().is_symlink() {
        return Err("Invalid extension directory.".into());
    }
    let config = format!("const VAAK = {};\n", serde_json::to_string(pair)?);
    for (file, contents) in SOURCES
        .iter()
        .map(|&(file, text)| (file, text.as_bytes()))
        .chain([
            ("connection.js", config.as_bytes()),
            ("vaak.png", &include_bytes!("../../icons/32x32.png")[..]),
        ])
    {
        let path = dir.join(file);
        if path.symlink_metadata().is_ok_and(|m| !m.is_file()) {
            return Err("Invalid extension file.".into());
        }
        fs::write(path, contents)?;
    }
    Ok(())
}

pub(super) fn configure(app: &AppHandle, action: &str) -> Native<Option<String>> {
    let (dir, config) = files(app)?;
    let recorder = app.state::<Recorder>();
    let mut running = recorder.bridge.running.lock().unwrap();
    let path = || Some(dir.to_string_lossy().into_owned());
    match action {
        "status" => {
            if running.is_none() && config.is_file() {
                return Err(
                    "One-click recording is unavailable. Reconnect the extension in Meetings."
                        .into(),
                );
            }
            return Ok(if running.is_some() { path() } else { None });
        }
        "disconnect" => {
            *running = None;
            recorder.bridge.pending.lock().unwrap().take();
            for file in [config, dir.join("connection.js")] {
                if let Err(e) = fs::remove_file(file) {
                    if e.kind() != io::ErrorKind::NotFound {
                        return Err(e.into());
                    }
                }
            }
            return Ok(None);
        }
        "restore" if !config.is_file() => return Ok(None),
        "prepare" | "restore" => {}
        _ => return Err("Unknown extension option.".into()),
    }
    if running.is_some() {
        return Ok(path());
    }
    let (listener, pair) = if action == "restore" {
        let pair: Pair = serde_json::from_slice(&fs::read(&config)?)?;
        if pair.port < 1024
            || pair.key.len() != 64
            || !pair.key.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("Invalid pairing. Reconnect the extension.".into());
        }
        (TcpListener::bind(("127.0.0.1", pair.port))?, pair)
    } else {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let pair = Pair {
            port: listener.local_addr()?.port(),
            key: format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple()),
        };
        (listener, pair)
    };
    listener.set_nonblocking(true)?;
    install(&dir, &pair)?;
    if action == "prepare" {
        fs::write(config, serde_json::to_vec(&pair)?)?;
    }
    let tag = Uuid::new_v4();
    let app = app.clone();
    thread::Builder::new()
        .name("meeting-extension".into())
        .spawn(move || {
            let recorder = app.state::<Recorder>();
            while *recorder.bridge.running.lock().unwrap() == Some(tag) {
                let mut pending = recorder.bridge.pending.lock().unwrap();
                if pending
                    .as_ref()
                    .is_some_and(|t| t.at.elapsed() >= Duration::from_secs(6))
                {
                    pending.take();
                }
                drop(pending);
                if let Ok((stream, peer)) = listener.accept() {
                    if peer.ip().is_loopback() {
                        if let Ok((tab, browser)) = authorize(stream, &pair) {
                            offer(&app, tag, browser, tab);
                        }
                    }
                }
                thread::sleep(Duration::from_millis(100));
            }
        })?;
    *running = Some(tag);
    Ok(path())
}

fn offer(app: &AppHandle, tag: Uuid, browser: MeetBrowser, mut tab: Tab) {
    let recorder = app.state::<Recorder>();
    if !matches!(super::windows_meet::scan(), super::detection::Observation::Active {provider: super::Provider::Meet, browser: Some(seen), ..} if seen == browser)
    {
        tab.notice("rejected");
        return;
    }
    let running = recorder.bridge.running.lock().unwrap();
    let mut pending = recorder.bridge.pending.lock().unwrap();
    let owner = recorder.lock();
    if *running != Some(tag)
        || pending.is_some()
        || owner.hotkey
        || owner.status.id.is_some()
        || owner.status.playing_id.is_some()
    {
        tab.notice("busy");
        return;
    }
    drop(owner);
    let id = Uuid::new_v4().to_string();
    let event = serde_json::json!({"id":id,"browser":browser,"fromExtension":true});
    *pending = Some(Ticket {
        id,
        browser,
        at: Instant::now(),
        tab,
    });
    if app
        .emit_to("main", "vaak://meeting-detected", event)
        .is_err()
    {
        pending.take();
    }
}

fn text(socket: &mut WebSocket<TcpStream>) -> Native<String> {
    match socket.read()? {
        Message::Text(s) => Ok(s.to_string()),
        _ => Err("Expected a pairing message.".into()),
    }
}

fn is_extension(origin: &str) -> bool {
    origin
        .strip_prefix("chrome-extension://")
        .is_some_and(|id| id.len() == 32 && id.bytes().all(|b| (b'a'..=b'p').contains(&b)))
}

fn authorize(stream: TcpStream, pair: &Pair) -> Native<(Tab, MeetBrowser)> {
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(Duration::from_secs(4)))?;
    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
    let host = format!("127.0.0.1:{}", pair.port);
    let cfg = WebSocketConfig::default()
        .read_buffer_size(4096)
        .max_frame_size(Some(1284))
        .max_message_size(Some(1284));
    let mut socket = accept_hdr_with_config(
        stream,
        move |req: &Request, response: Response| {
            if req.uri() == "/meet"
                && req
                    .headers()
                    .get("host")
                    .is_some_and(|value| value == host.as_str())
                && req
                    .headers()
                    .get("origin")
                    .and_then(|v| v.to_str().ok())
                    .is_some_and(is_extension)
            {
                Ok(response)
            } else {
                Err(HttpResponse::builder().status(403).body(None).unwrap())
            }
        },
        Some(cfg),
    )?;
    let client = Uuid::parse_str(&text(&mut socket)?)?;
    let server = Uuid::new_v4().simple().to_string();
    let key = hmac::Key::new(hmac::HMAC_SHA256, pair.key.as_bytes());
    let challenge = format!("{client} {server}");
    let tag = hmac::sign(&key, format!("desktop {challenge}").as_bytes());
    socket.send(Message::text(format!(
        "{server} {}",
        STANDARD.encode(tag.as_ref())
    )))?;
    let proof = text(&mut socket)?;
    let (name, value) = proof.split_once(' ').ok_or("Missing confirmation.")?;
    let browser = match name {
        "chrome" => MeetBrowser::Chrome,
        "edge" => MeetBrowser::Edge,
        _ => return Err("Unsupported browser.".into()),
    };
    hmac::verify(
        &key,
        format!("record {name} {challenge}").as_bytes(),
        &STANDARD.decode(value)?,
    )
    .map_err(|_| "Pairing failed.")?;
    socket.get_ref().set_nodelay(true)?;
    socket.get_ref().set_nonblocking(true)?;
    Ok((Tab::connected(socket), browser))
}

#[cfg(test)]
pub(super) fn fixture(bridge: &Bridge) -> (std::process::Child, Tab) {
    use std::{
        io::Write,
        process::{Command, Stdio},
    };
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let pair = Pair {
        port: listener.local_addr().unwrap().port(),
        key: format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple()),
    };
    let mut child = Command::new("python")
        .args(["-B", "-u"])
        .arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../tools/meetings/check_extension.py"
        ))
        .arg("--native")
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    writeln!(
        child.stdin.take().unwrap(),
        "{}",
        serde_json::to_string(&pair).unwrap()
    )
    .unwrap();
    let start = Instant::now();
    loop {
        if let Ok((stream, _)) = listener.accept() {
            let (tab, browser) = authorize(stream, &pair).unwrap();
            let (expected, other) =
                if std::env::var("VAAK_MEET_TEST_BROWSER").as_deref() == Ok("msedge") {
                    (MeetBrowser::Edge, MeetBrowser::Chrome)
                } else {
                    (MeetBrowser::Chrome, MeetBrowser::Edge)
                };
            assert_eq!(browser, expected);
            *bridge.pending.lock().unwrap() = Some(Ticket {
                id: "fixture".into(),
                browser,
                at: Instant::now(),
                tab,
            });
            assert!(bridge.take("other", Some(browser)).is_err());
            assert!(bridge.take("fixture", Some(other)).is_err());
            let tab = bridge.take("fixture", Some(browser)).unwrap();
            assert!(bridge.take("fixture", Some(browser)).is_err());
            return (child, tab);
        }
        assert!(
            child.try_wait().unwrap().is_none() && start.elapsed() < Duration::from_secs(100),
            "No toolbar connection"
        );
        thread::sleep(Duration::from_millis(20));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn page_origins_are_ineligible_for_toolbar_requests() {
        assert!(is_extension(
            "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
        ));
        for origin in [
            "null",
            "https://meet.google.com",
            "http://127.0.0.1:4173",
            "chrome-extension://id",
            "chrome-extension://abcdefghijklmnopabcdefghijklmnop/",
        ] {
            assert!(!is_extension(origin));
        }
        assert!(Bridge::default()
            .take("fake", Some(MeetBrowser::Chrome))
            .is_err());
    }
}
