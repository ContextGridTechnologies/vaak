use crate::providers::errors::{ProviderError, ProviderFailure};
use rmcp::{
    model::CallToolRequestParams, service::RunningService, transport::TokioChildProcess,
    RoleClient, ServiceExt,
};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::sync::Mutex;

mod desktop;
use desktop::Window;

#[derive(Default)]
struct RuntimeSession {
    client: Option<RunningService<RoleClient, ()>>,
    target: DesktopTarget,
}

#[derive(Default)]
struct DesktopTarget {
    window: Option<Window>,
    refs: HashSet<String>,
}

const FLAUI_VERSION: &str = "0.2.0";

#[cfg(target_arch = "x86_64")]
pub const FLAUI_ARCHIVE_NAME: &str = "FlaUI-MCP-win-x64-0.2.0-self-contained.zip";
#[cfg(target_arch = "x86_64")]
const FLAUI_ARCHIVE_SHA256: &str =
    "6428bb38aef433d8754b48cbaaff4f1eca5e98c107e89b0ad90399a9fcb1a106";

#[cfg(target_arch = "aarch64")]
pub const FLAUI_ARCHIVE_NAME: &str = "FlaUI-MCP-win-arm64-0.2.0-self-contained.zip";
#[cfg(target_arch = "aarch64")]
const FLAUI_ARCHIVE_SHA256: &str =
    "1a00162fc1a7c3fac924dfc5702cd66deb51d3a9f6a870c1e339a3defb6e20a4";

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpDiscoveredTool {
    pub name: String,
    pub description: String,
    pub input_schema: serde_json::Value,
}

pub struct McpRuntimeManager {
    install_root: PathBuf,
    bundled_archive: Option<PathBuf>,
    clients: Mutex<HashMap<String, RuntimeSession>>,
}

impl McpRuntimeManager {
    #[cfg(test)]
    pub fn new(app_data_dir: impl AsRef<Path>) -> Self {
        Self {
            install_root: app_data_dir.as_ref().join("mcp").join("flaui-mcp"),
            bundled_archive: None,
            clients: Mutex::new(HashMap::new()),
        }
    }

    pub fn with_bundled_archive(
        app_data_dir: impl AsRef<Path>,
        bundled_archive: impl Into<PathBuf>,
    ) -> Self {
        Self {
            install_root: app_data_dir.as_ref().join("mcp").join("flaui-mcp"),
            bundled_archive: Some(bundled_archive.into()),
            clients: Mutex::new(HashMap::new()),
        }
    }

    pub fn executable_path(&self) -> PathBuf {
        self.install_root.join(FLAUI_VERSION).join("FlaUI.Mcp.exe")
    }

    pub fn provision_bundled(&self, archive_path: &Path) -> Result<bool, ProviderError> {
        self.provision_archive(archive_path, FLAUI_ARCHIVE_SHA256)
    }

    pub fn install_bundled(&self) -> Result<bool, ProviderError> {
        let archive = self
            .bundled_archive
            .as_deref()
            .ok_or_else(|| runtime_error("FlaUI MCP bundled archive is unavailable"))?;
        self.provision_bundled(archive)
    }

    fn provision_archive(
        &self,
        archive_path: &Path,
        expected_sha256: &str,
    ) -> Result<bool, ProviderError> {
        if sha256_file(archive_path)? != expected_sha256 {
            return Err(runtime_error(
                "FlaUI MCP archive failed SHA-256 verification",
            ));
        }
        fs::create_dir_all(&self.install_root).map_err(io_error)?;
        let _install_lock = InstallLock::acquire(self.install_root.join(".install.lock"))?;
        let target = self.install_root.join(FLAUI_VERSION);
        let marker = target.join(".archive-sha256");
        if self.executable_path().is_file()
            && fs::read_to_string(marker).is_ok_and(|digest| digest.trim() == expected_sha256)
        {
            return Ok(false);
        }

        let staging = self
            .install_root
            .join(format!("{FLAUI_VERSION}.staging-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&staging).map_err(io_error)?;
        let result = (|| {
            extract_archive(archive_path, &staging)?;
            if !staging.join("FlaUI.Mcp.exe").is_file() {
                return Err(runtime_error("FlaUI MCP archive is missing FlaUI.Mcp.exe"));
            }
            fs::write(staging.join(".archive-sha256"), expected_sha256).map_err(io_error)?;
            if target.exists() {
                fs::remove_dir_all(&target).map_err(io_error)?;
            }
            fs::rename(&staging, &target).map_err(io_error)?;
            Ok(true)
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(staging);
        }
        result
    }

    pub async fn list_tools(&self) -> Result<Vec<McpDiscoveredTool>, ProviderError> {
        let result = self.list_tools_for("manager.health").await;
        self.stop_session("manager.health").await;
        result
    }

    pub async fn list_tools_for(
        &self,
        runtime_session_id: &str,
    ) -> Result<Vec<McpDiscoveredTool>, ProviderError> {
        validate_runtime_session_id(runtime_session_id)?;
        let mut clients = self.clients.lock().await;
        let session = clients.entry(runtime_session_id.to_string()).or_default();
        self.ensure_client(session).await?;
        let client = &mut session.client;
        let request = tokio::time::timeout(
            Duration::from_secs(10),
            client
                .as_ref()
                .expect("client was initialized")
                .list_all_tools(),
        )
        .await;
        let tools = match request {
            Ok(Ok(tools)) => tools,
            Ok(Err(err)) => {
                client.take();
                return Err(runtime_error(format!(
                    "FlaUI MCP tool discovery failed: {err}"
                )));
            }
            Err(_) => {
                client.take();
                return Err(runtime_error("FlaUI MCP tool discovery timed out"));
            }
        };

        tools
            .into_iter()
            .filter(|tool| {
                super::FLAUI_TOOLS
                    .iter()
                    .any(|(name, _)| *name == tool.name)
            })
            .map(|tool| {
                let input_schema = serde_json::Value::Object((*tool.input_schema).clone());
                if serde_json::to_vec(&input_schema).map_or(true, |json| json.len() > 64 * 1024) {
                    return Err(runtime_error("FlaUI MCP returned an invalid tool schema"));
                }
                Ok(McpDiscoveredTool {
                    name: tool.name.into_owned(),
                    description: tool
                        .description
                        .map_or_else(String::new, |value| value.into_owned()),
                    input_schema,
                })
            })
            .collect()
    }

    pub async fn call_tool_for(
        &self,
        runtime_session_id: &str,
        name: &str,
        mut arguments: Value,
    ) -> Result<serde_json::Value, ProviderError> {
        validate_runtime_session_id(runtime_session_id)?;
        if !super::FLAUI_TOOLS
            .iter()
            .any(|(tool_name, _)| *tool_name == name)
        {
            return Err(runtime_error(
                "FlaUI MCP tool is not in the reviewed catalog",
            ));
        }
        if serde_json::to_vec(&arguments).map_or(true, |json| json.len() > 1024 * 1024) {
            return Err(runtime_error("MCP tool arguments are too large"));
        }

        let mut clients = self.clients.lock().await;
        let session = clients.entry(runtime_session_id.to_string()).or_default();
        self.ensure_client(session).await?;
        // Commit the binding only after both checks pass. Errors and cancelled calls
        // must not leave the previous window available to a subsequent action.
        let mut target = std::mem::take(&mut session.target);
        let current = desktop::foreground();
        validate_flaui_call(name, &arguments, current.as_ref().map(|w| w.title.as_str()))?;
        target.prepare(name, &mut arguments, current.as_ref())?;
        let client = &mut session.client;
        let params = CallToolRequestParams::new(name.to_string()).with_arguments(
            arguments
                .as_object()
                .expect("validated tool arguments")
                .clone(),
        );
        let request = tokio::time::timeout(
            Duration::from_secs(35),
            client
                .as_ref()
                .expect("client was initialized")
                .call_tool(params),
        )
        .await;
        let result = match request {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => {
                client.take();
                return Err(runtime_error("FlaUI MCP tool call failed"));
            }
            Err(_) => {
                client.take();
                return Err(runtime_error("FlaUI MCP tool call timed out"));
            }
        };
        let result = serde_json::to_value(result)
            .map_err(|_| runtime_error("FlaUI MCP returned an invalid tool result"))?;
        let windows = match name {
            "windows_launch" | "windows_list_windows" => desktop::visible_windows(),
            _ => Vec::new(),
        };
        let result = target.finish(name, &arguments, desktop::foreground(), result, &windows)?;
        session.target = target;
        Ok(result)
    }

    pub async fn stop(&self) {
        let mut clients = self.clients.lock().await;
        for session in clients.values_mut() {
            if let Some(mut client) = session.client.take() {
                let _ = client.close_with_timeout(Duration::from_secs(3)).await;
            }
        }
        clients.clear();
    }

    pub async fn stop_session(&self, runtime_session_id: &str) {
        let client = self.clients.lock().await.remove(runtime_session_id);
        if let Some(mut client) = client.and_then(|session| session.client) {
            let _ = client.close_with_timeout(Duration::from_secs(3)).await;
        }
    }

    #[cfg(test)]
    async fn active_runtime_count(&self) -> usize {
        self.clients
            .lock()
            .await
            .values()
            .filter(|session| {
                session
                    .client
                    .as_ref()
                    .is_some_and(|client| !client.is_closed())
            })
            .count()
    }

    pub async fn uninstall(&self) -> Result<bool, ProviderError> {
        self.stop().await;
        let target = self.install_root.join(FLAUI_VERSION);
        if !target.exists() {
            return Ok(false);
        }
        fs::remove_dir_all(target).map_err(io_error)?;
        Ok(true)
    }

    async fn ensure_client(&self, session: &mut RuntimeSession) -> Result<(), ProviderError> {
        if session
            .client
            .as_ref()
            .is_some_and(|service| !service.is_closed())
        {
            return Ok(());
        }
        session.target = DesktopTarget::default();
        let executable = self.executable_path();
        if !executable.is_file() {
            return Err(runtime_error("FlaUI MCP is not installed"));
        }
        let mut command = tokio::process::Command::new(&executable);
        command.current_dir(
            executable
                .parent()
                .expect("installed executable has a parent"),
        );
        let transport = TokioChildProcess::new(command)
            .map_err(|err| runtime_error(format!("could not start FlaUI MCP: {err}")))?;
        let service = tokio::time::timeout(Duration::from_secs(10), ().serve(transport))
            .await
            .map_err(|_| runtime_error("FlaUI MCP startup timed out"))?
            .map_err(|err| runtime_error(format!("FlaUI MCP startup failed: {err}")))?;
        session.client = Some(service);
        Ok(())
    }
}

struct InstallLock(PathBuf);

impl InstallLock {
    fn acquire(path: PathBuf) -> Result<Self, ProviderError> {
        fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&path)
            .and_then(|mut file| writeln!(file, "{}", std::process::id()))
            .map_err(|err| runtime_error(format!("FlaUI MCP installation is busy: {err}")))?;
        Ok(Self(path))
    }
}

impl Drop for InstallLock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn sha256_file(path: &Path) -> Result<String, ProviderError> {
    let mut file = fs::File::open(path).map_err(io_error)?;
    let mut digest = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(io_error)?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    Ok(format!("{:x}", digest.finalize()))
}

fn extract_archive(archive_path: &Path, destination: &Path) -> Result<(), ProviderError> {
    let file = fs::File::open(archive_path).map_err(io_error)?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|err| runtime_error(format!("invalid FlaUI MCP archive: {err}")))?;
    if archive.len() > 64 {
        return Err(runtime_error("FlaUI MCP archive contains too many files"));
    }
    let mut extracted_bytes = 0_u64;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|err| runtime_error(format!("invalid FlaUI MCP archive entry: {err}")))?;
        let relative = entry
            .enclosed_name()
            .ok_or_else(|| runtime_error("FlaUI MCP archive contains an unsafe path"))?;
        extracted_bytes = extracted_bytes.saturating_add(entry.size());
        if extracted_bytes > 256 * 1024 * 1024 {
            return Err(runtime_error("FlaUI MCP archive is too large"));
        }
        let output = destination.join(relative);
        if entry.is_dir() {
            fs::create_dir_all(output).map_err(io_error)?;
            continue;
        }
        if let Some(parent) = output.parent() {
            fs::create_dir_all(parent).map_err(io_error)?;
        }
        let mut output = fs::File::create(output).map_err(io_error)?;
        std::io::copy(&mut entry, &mut output).map_err(io_error)?;
        output.sync_all().map_err(io_error)?;
    }
    Ok(())
}

fn validate_flaui_call(
    name: &str,
    arguments: &Value,
    foreground_title: Option<&str>,
) -> Result<(), ProviderError> {
    let object = arguments
        .as_object()
        .ok_or_else(|| runtime_error("MCP tool arguments must be a JSON object"))?;
    if matches!(name, "windows_batch" | "windows_close")
        || object
            .keys()
            .any(|field| !super::flaui_fields(name).contains(&field.as_str()))
    {
        return Err(ProviderError::new(
            "mcp_tool_denied",
            "Unsupported Windows tool or argument",
        ));
    }
    if matches!(name, "windows_launch" | "windows_focus") {
        let key = if name == "windows_launch" {
            "app"
        } else {
            "title"
        };
        let target = arguments[key].as_str().unwrap_or_default().trim();
        if target.is_empty()
            || target.chars().any(char::is_control)
            || is_protected_window_title(target)
        {
            return Err(ProviderError::new(
                "mcp_tool_denied",
                "Invalid Windows target",
            ));
        }
    } else if name != "windows_list_windows"
        && foreground_title.is_none_or(is_protected_window_title)
    {
        return Err(unverified());
    }
    if matches!(
        name,
        "windows_type" | "windows_fill" | "windows_click" | "windows_get_text"
    ) && arguments["ref"].as_str().is_none_or(str::is_empty)
    {
        return Err(stale_reference());
    }
    Ok(())
}

fn unverified() -> ProviderError {
    ProviderError::new(
        "mcp_target_unverified",
        "Focus the intended application by name before continuing",
    )
}

fn stale_reference() -> ProviderError {
    ProviderError::new(
        "mcp_stale_reference",
        "Focus the intended window again and take a fresh snapshot",
    )
}

fn is_protected_window_title(value: &str) -> bool {
    value.to_ascii_lowercase().contains("vaak")
}

fn text_result(text: &str) -> Value {
    json!({"content": [{"type": "text", "text": text}]})
}

fn resolve_window(windows: &[Window], name: &str) -> Result<Window, ProviderError> {
    let mut matches = windows
        .iter()
        .filter(|w| w.title.eq_ignore_ascii_case(name) || w.matches_app(name));
    let window = matches.next().ok_or_else(unverified)?;
    if matches.next().is_some()
        || windows
            .iter()
            .any(|w| w.hwnd != window.hwnd && w.title.eq_ignore_ascii_case(&window.title))
    {
        return Err(unverified());
    }
    Ok(window.clone())
}

impl DesktopTarget {
    fn prepare(
        &mut self,
        name: &str,
        args: &mut Value,
        current: Option<&Window>,
    ) -> Result<(), ProviderError> {
        match name {
            "windows_focus" => {
                let window = resolve_window(
                    &desktop::visible_windows(),
                    args["title"].as_str().ok_or_else(unverified)?.trim(),
                )?;
                args["title"] = Value::String(window.title.clone());
                self.window = Some(window);
                self.refs.clear();
            }
            "windows_launch" => *self = Self::default(),
            "windows_list_windows" => {}
            _ => {
                if self.window.is_none() || self.window.as_ref() != current {
                    return Err(unverified());
                }
                if let Some(reference) = args.get("ref") {
                    if !reference.as_str().is_some_and(|r| self.refs.contains(r)) {
                        return Err(stale_reference());
                    }
                }
            }
        }
        Ok(())
    }

    fn finish(
        &mut self,
        name: &str,
        args: &Value,
        current: Option<Window>,
        result: Value,
        visible: &[Window],
    ) -> Result<Value, ProviderError> {
        if result["isError"] == true {
            return Err(runtime_error("Windows tool returned an error"));
        }
        // Never forward raw launch/focus results, window lists or connector metadata.
        if name == "windows_list_windows" {
            let names: Vec<_> = visible
                .iter()
                .map(Window::name)
                .filter(|name| {
                    !name.is_empty()
                        && name
                            .chars()
                            .all(|c| c.is_alphanumeric() || " ._-".contains(c))
                })
                .collect();
            return Ok(text_result(&names.join("\n")));
        }
        let window = current.ok_or_else(unverified)?;
        if name == "windows_launch" {
            let app = args["app"].as_str().ok_or_else(unverified)?.trim();
            if !window.matches_app(app) || resolve_window(visible, app)? != window {
                return Err(unverified());
            }
            self.window = Some(window);
            return Ok(text_result(
                "Requested application verified in the foreground.",
            ));
        }
        if self.window.as_ref() != Some(&window) {
            return Err(unverified());
        }
        let item = &result["content"][0];
        match name {
            "windows_snapshot" | "windows_get_text" => {
                let text = item["text"].as_str().ok_or_else(unverified)?;
                if name == "windows_snapshot" {
                    self.refs = snapshot_refs(text, &window.title)?;
                }
                Ok(text_result(text))
            }
            "windows_screenshot" => {
                let png = item["data"]
                    .as_str()
                    .filter(|_| item["type"] == "image" && item["mimeType"] == "image/png")
                    .ok_or_else(unverified)?;
                Ok(json!({"content":[{"type":"image","mimeType":"image/png","data":png}]}))
            }
            "windows_focus" => Ok(text_result("Requested window verified in the foreground.")),
            _ => Ok(text_result(
                "Action dispatched. Verify the result before confirming.",
            )),
        }
    }
}

fn snapshot_refs(text: &str, title: &str) -> Result<HashSet<String>, ProviderError> {
    // FlaUI 0.2.0 numbers each new snapshot wNe1, wNe2, ... . Do not accept references
    // from a previous tree even if the underlying connector still remembers them.
    let title = title
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
        .replace('\r', "");
    let prefix = text
        .strip_prefix(&format!("- window \"{title}\" [ref=w"))
        .and_then(|s| s.split_once("e1]"))
        .map(|(n, _)| n)
        .filter(|n| !n.is_empty() && n.bytes().all(|c| c.is_ascii_digit()))
        .ok_or_else(unverified)?;
    let prefix = format!("w{prefix}e");
    Ok(text
        .lines()
        .filter_map(|line| {
            let (_, rest) = line.rsplit_once(" [ref=")?;
            let (reference, _) = rest.split_once(']')?;
            let number = reference.strip_prefix(&prefix)?;
            (!number.is_empty() && number.bytes().all(|c| c.is_ascii_digit()))
                .then(|| reference.to_string())
        })
        .collect())
}

fn io_error(err: std::io::Error) -> ProviderError {
    ProviderFailure::SettingsStore(err.to_string()).into()
}

fn runtime_error(message: impl Into<String>) -> ProviderError {
    ProviderError::new("mcp_runtime_failed", message.into())
}

fn validate_runtime_session_id(value: &str) -> Result<(), ProviderError> {
    if value.trim().is_empty() || value.len() > 128 || value.chars().any(char::is_control) {
        Err(runtime_error("invalid MCP runtime session ID"))
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::fs;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("vaak-mcp-runtime-{name}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_archive(path: &Path, entries: &[(&str, &[u8])]) -> String {
        let file = fs::File::create(path).unwrap();
        let mut archive = zip::ZipWriter::new(file);
        for (name, contents) in entries {
            archive
                .start_file(*name, SimpleFileOptions::default())
                .unwrap();
            archive.write_all(contents).unwrap();
        }
        archive.finish().unwrap();
        let bytes = fs::read(path).unwrap();
        format!("{:x}", Sha256::digest(bytes))
    }

    #[test]
    fn provisions_a_verified_archive_atomically_and_idempotently() {
        let dir = temp_dir("install");
        let archive = dir.join("flaui.zip");
        let digest = write_archive(&archive, &[("FlaUI.Mcp.exe", b"test-server")]);
        let runtime = McpRuntimeManager::new(&dir);

        assert!(runtime.provision_archive(&archive, &digest).unwrap());
        assert_eq!(fs::read(runtime.executable_path()).unwrap(), b"test-server");
        assert!(!runtime.provision_archive(&archive, &digest).unwrap());

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_digest_mismatch_and_zip_traversal() {
        let dir = temp_dir("reject");
        let archive = dir.join("flaui.zip");
        let digest = write_archive(&archive, &[("../outside.exe", b"bad")]);
        let runtime = McpRuntimeManager::new(&dir);

        assert!(runtime.provision_archive(&archive, "wrong").is_err());
        assert!(runtime.provision_archive(&archive, &digest).is_err());
        assert!(!dir.join("outside.exe").exists());

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn flaui_policy_blocks_batch_destructive_and_vaak_targeting_paths() {
        assert!(validate_flaui_call("windows_batch", &serde_json::json!({}), None).is_err());
        assert!(
            validate_flaui_call("windows_close", &serde_json::json!({ "handle": "1" }), None)
                .is_err()
        );
        assert!(validate_flaui_call(
            "windows_snapshot",
            &serde_json::json!({ "handle": "1" }),
            None
        )
        .is_err());
        assert!(
            validate_flaui_call("windows_snapshot", &serde_json::json!({}), Some("Vaak")).is_err()
        );
        assert!(validate_flaui_call(
            "windows_focus",
            &serde_json::json!({ "title": "Vaak" }),
            None
        )
        .is_err());
        assert!(validate_flaui_call(
            "windows_focus",
            &serde_json::json!({ "title": "Notepad" }),
            None
        )
        .is_ok());
    }

    #[test]
    fn only_target_scoped_desktop_arguments_are_allowed() {
        use serde_json::json;
        for (name, args) in [
            ("windows_focus", json!({"title": "  "})),
            ("windows_snapshot", json!({"title": "Other"})),
            ("windows_screenshot", json!({"fullScreen": true})),
            ("windows_screenshot", json!({"savePath": "image.png"})),
            ("windows_type", json!({"text": "missing reference"})),
        ] {
            assert!(
                validate_flaui_call(name, &args, Some("Editor")).is_err(),
                "{name}"
            );
        }
    }

    #[test]
    fn launch_does_not_forward_an_unrelated_window_or_metadata() {
        let mut target = DesktopTarget::default();
        let reply = json!({
            "content": [{"type":"text","text":"Launched calc.exe\nWindow handle: w1\nTitle: Private Inbox"}],
            "structuredContent": {"title":"Private Inbox"}
        });
        let wrong = window("Private Inbox", "browser.exe");
        let calculator = window("Calculator", "CalculatorApp.exe");
        let visible = [calculator.clone()];
        let result = target.finish(
            "windows_launch",
            &json!({"app":"calc.exe"}),
            Some(wrong),
            reply.clone(),
            &visible,
        );
        assert!(result.is_err());
        assert!(!result.unwrap_err().message.contains("Private"));
        let result = target.finish(
            "windows_launch",
            &json!({"app":"calc.exe"}),
            Some(calculator),
            reply,
            &visible,
        );
        assert!(!result.unwrap().to_string().contains("Private"));
    }

    #[test]
    fn launch_cannot_bind_an_arbitrary_window_of_the_requested_app() {
        let first = window("Draft", "editor.exe");
        let second = Window {
            hwnd: 2,
            title: "Different document".into(),
            ..first.clone()
        };
        let mut target = DesktopTarget::default();
        let result = target.finish(
            "windows_launch",
            &json!({"app": "editor.exe"}),
            Some(first.clone()),
            text_result("Launched editor.exe"),
            &[first, second],
        );
        assert!(result.is_err());
        assert!(target.window.is_none());
    }

    #[test]
    fn window_list_exposes_only_application_names_and_no_diagnostics() {
        let mut target = DesktopTarget::default();
        let private = window("Inbox - private@example.test", "browser.exe");
        let mut reply = text_result(&private.title);
        reply["structuredContent"] = json!({"title": private.title});
        let visible = [private];
        let list = target.finish(
            "windows_list_windows",
            &json!({}),
            None,
            reply.clone(),
            &visible,
        );
        assert_eq!(list.unwrap(), text_result("browser"));
        reply["isError"] = true.into();
        let error = target.finish("windows_list_windows", &json!({}), None, reply, &visible);
        assert!(!error.unwrap_err().message.contains("private"));
    }

    fn window(title: &str, image: &str) -> Window {
        Window {
            hwnd: 1,
            pid: 11,
            title: title.into(),
            image: image.into(),
            app_id: None,
        }
    }

    #[test]
    fn focus_success_depends_on_the_real_window_not_the_connector_reply() {
        let expected = window("Editor", "editor.exe");
        let mut target = DesktopTarget {
            window: Some(expected.clone()),
            ..Default::default()
        };
        let reply =
            json!({"content":[{"type":"text","text":"Focused window \"Editor\" (handle: w2)"}]});
        for current in [
            None,
            Some(Window {
                hwnd: 2,
                ..expected.clone()
            }),
            Some(Window {
                pid: 12,
                ..expected.clone()
            }),
            Some(Window {
                title: "Other tab".into(),
                ..expected.clone()
            }),
        ] {
            assert!(target
                .finish(
                    "windows_focus",
                    &json!({"title":"Editor"}),
                    current,
                    reply.clone(),
                    &[],
                )
                .is_err());
        }
    }

    #[test]
    fn snapshot_must_belong_to_target_and_replace_its_previous_references() {
        let editor = window("Editor", "editor.exe");
        let mut target = DesktopTarget {
            window: Some(editor.clone()),
            ..Default::default()
        };
        let snapshot = |text| json!({"content":[{"type":"text","text":text}]});
        assert!(target
            .finish(
                "windows_snapshot",
                &json!({}),
                Some(editor.clone()),
                snapshot("- window \"Other\" [ref=w1e1]"),
                &[],
            )
            .is_err());
        target
            .finish(
                "windows_snapshot",
                &json!({}),
                Some(editor.clone()),
                snapshot("- window \"Editor\" [ref=w2e1]\n  - button \"Apply\" [ref=w2e2]"),
                &[],
            )
            .unwrap();
        assert!(target.refs.contains("w2e2"));
        target
            .finish(
                "windows_snapshot",
                &json!({}),
                Some(editor),
                snapshot("- window \"Editor\" [ref=w3e1]"),
                &[],
            )
            .unwrap();
        assert!(!target.refs.contains("w2e2"));
    }

    #[test]
    fn selecting_an_ambiguous_app_or_title_fails_closed() {
        let first = window("Draft", "editor.exe");
        let second = Window {
            hwnd: 2,
            title: "Other".into(),
            ..first.clone()
        };
        let windows = [first, second];
        assert!(resolve_window(&windows, "editor").is_err());
        assert!(resolve_window(&windows, "Dra").is_err());
        assert_eq!(resolve_window(&windows, "Draft").unwrap().hwnd, 1);
    }

    #[test]
    fn stale_references_and_wrong_foreground_are_rejected_before_dispatch() {
        let editor = window("Editor", "editor.exe");
        let other = Window {
            hwnd: 77,
            ..editor.clone()
        };
        let mut target = DesktopTarget {
            window: Some(editor.clone()),
            refs: HashSet::from(["w3e2".into()]),
        };
        for name in [
            "windows_click",
            "windows_type",
            "windows_fill",
            "windows_get_text",
            "windows_send_keys",
            "windows_screenshot",
        ] {
            assert!(target
                .prepare(name, &mut json!({"ref":"w3e2"}), Some(&other))
                .is_err());
            assert!(target
                .prepare(name, &mut json!({"ref":"w1e2"}), Some(&editor))
                .is_err());
            assert!(target
                .prepare(name, &mut json!({"ref":"w3e2"}), Some(&editor))
                .is_ok());
        }
    }

    #[test]
    #[ignore = "requires the downloaded pinned FlaUI MCP Windows runtime"]
    fn live_pinned_flaui_runtime_reports_the_reviewed_tool_surface() {
        let dir = temp_dir("live");
        let archive = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("mcp")
            .join(FLAUI_ARCHIVE_NAME);
        let runtime = McpRuntimeManager::with_bundled_archive(&dir, archive);
        runtime.install_bundled().unwrap();
        let tokio = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();

        let tools = tokio
            .block_on(runtime.list_tools_for("voice-session-a"))
            .unwrap();
        assert_eq!(tools.len(), 12);
        assert!(tools.iter().any(|tool| tool.name == "windows_snapshot"));
        assert!(tools.iter().any(|tool| tool.name == "windows_click"));
        let windows = tokio
            .block_on(runtime.call_tool_for(
                "voice-session-a",
                "windows_list_windows",
                serde_json::json!({}),
            ))
            .unwrap();
        assert_ne!(windows["isError"], serde_json::json!(true));
        assert!(windows["content"].is_array());
        tokio
            .block_on(runtime.list_tools_for("voice-session-b"))
            .unwrap();
        assert_eq!(tokio.block_on(runtime.active_runtime_count()), 2);
        tokio.block_on(runtime.stop_session("voice-session-a"));
        assert_eq!(tokio.block_on(runtime.active_runtime_count()), 1);
        let unbound = tokio.block_on(runtime.call_tool_for(
            "voice-session-b",
            "windows_get_text",
            serde_json::json!({"ref": "w1e1"}),
        ));
        tokio.block_on(runtime.stop());

        fs::remove_dir_all(dir).unwrap();
        assert_eq!(unbound.unwrap_err().code, "mcp_target_unverified");
        let list = windows["content"][0]["text"].as_str().unwrap();
        assert!(!list.contains('"') && !list.contains("w1:"));
    }
}
