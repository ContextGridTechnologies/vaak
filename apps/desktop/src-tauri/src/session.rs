use crate::platform;
use crate::platform::common::FocusedFieldInfo;
use serde::Serialize;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, Runtime};

#[cfg(target_os = "macos")]
mod macos_hotkey;
#[cfg(target_os = "macos")]
use std::thread;
#[cfg(windows)]
use std::{thread, time::Duration};
#[cfg(windows)]
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP,
    VIRTUAL_KEY, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
};

const HOTKEY_EVENT: &str = "vaak://session-hotkey";
#[cfg(target_os = "macos")]
pub const DEFAULT_DICTATION_BINDING_LABEL: &str = "Control+Command";
#[cfg(not(target_os = "macos"))]
pub const DEFAULT_DICTATION_BINDING_LABEL: &str = "Ctrl+Win";

#[derive(Clone, Debug)]
struct ModifierHotkey {
    ctrl: bool,
    shift: bool,
    win: bool,
    alt: bool,
}

impl ModifierHotkey {
    fn command_variant(&self) -> Self {
        Self {
            ctrl: self.ctrl,
            shift: self.shift,
            win: self.win,
            alt: true,
        }
    }

    fn label(&self) -> String {
        let mut parts = Vec::new();
        if self.ctrl {
            #[cfg(target_os = "macos")]
            parts.push("Control");
            #[cfg(not(target_os = "macos"))]
            parts.push("Ctrl");
        }
        if self.shift {
            parts.push("Shift");
        }
        if self.win {
            #[cfg(target_os = "macos")]
            parts.push("Command");
            #[cfg(not(target_os = "macos"))]
            parts.push("Win");
        }
        if self.alt {
            #[cfg(target_os = "macos")]
            parts.push("Option");
            #[cfg(not(target_os = "macos"))]
            parts.push("Alt");
        }
        parts.join("+")
    }

    #[cfg(windows)]
    fn is_down(&self) -> bool {
        (!self.ctrl || is_ctrl_down())
            && (!self.shift || is_shift_down())
            && (!self.win || is_win_down())
            && (!self.alt || is_alt_down())
    }
}

pub struct SessionSnapshot {
    pub last_dictation_target: Option<FocusedFieldInfo>,
    pub monitor_started: bool,
    pub dictation_binding_label: String,
}

impl Default for SessionSnapshot {
    fn default() -> Self {
        Self {
            last_dictation_target: None,
            monitor_started: false,
            dictation_binding_label: DEFAULT_DICTATION_BINDING_LABEL.to_string(),
        }
    }
}

#[derive(Default)]
pub struct SessionStore {
    inner: Mutex<SessionSnapshot>,
}

impl SessionStore {
    pub fn set_dictation_target(&self, field: FocusedFieldInfo) {
        if let Ok(mut snapshot) = self.inner.lock() {
            snapshot.last_dictation_target = Some(field);
        }
    }

    pub fn clear_dictation_target(&self) {
        if let Ok(mut snapshot) = self.inner.lock() {
            snapshot.last_dictation_target = None;
        }
    }

    pub fn get_dictation_target(&self) -> Option<FocusedFieldInfo> {
        self.inner
            .lock()
            .ok()
            .and_then(|snapshot| snapshot.last_dictation_target.clone())
    }

    pub fn take_dictation_target(&self) -> Option<FocusedFieldInfo> {
        self.inner
            .lock()
            .ok()
            .and_then(|mut snapshot| snapshot.last_dictation_target.take())
    }

    #[allow(dead_code)]
    pub fn get_dictation_target_stable_id(&self) -> Option<String> {
        self.get_dictation_target().map(|field| field.stable_id)
    }

    pub fn hotkey_bindings(&self) -> HotkeyBindings {
        let dictation = self
            .inner
            .lock()
            .ok()
            .map(|snapshot| snapshot.dictation_binding_label.clone())
            .unwrap_or_else(|| DEFAULT_DICTATION_BINDING_LABEL.to_string());
        let command = command_binding_label(&dictation)
            .unwrap_or_else(|_| format!("{DEFAULT_DICTATION_BINDING_LABEL}+Alt"));

        HotkeyBindings { dictation, command }
    }

    pub fn set_dictation_hotkey(&self, shortcut: &str) -> Result<HotkeyBindings, String> {
        let normalized = normalize_dictation_hotkey_label(shortcut)?;

        if let Ok(mut snapshot) = self.inner.lock() {
            snapshot.dictation_binding_label = normalized.clone();
        }

        Ok(HotkeyBindings {
            command: command_binding_label(&normalized)?,
            dictation: normalized,
        })
    }

    pub fn dictation_hotkey(&self) -> String {
        self.inner
            .lock()
            .ok()
            .map(|snapshot| snapshot.dictation_binding_label.clone())
            .unwrap_or_else(|| DEFAULT_DICTATION_BINDING_LABEL.to_string())
    }

    fn mark_monitor_started(&self) -> bool {
        if let Ok(mut snapshot) = self.inner.lock() {
            if snapshot.monitor_started {
                return false;
            }
            snapshot.monitor_started = true;
            return true;
        }
        false
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeySessionEvent {
    pub mode: String,
    pub phase: String,
    pub shortcut: String,
    pub field: Option<FocusedFieldInfo>,
    pub error: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyBindings {
    pub dictation: String,
    pub command: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ActiveMode {
    Idle,
    Dictation,
    Command,
}

pub fn normalize_dictation_hotkey_label(shortcut: &str) -> Result<String, String> {
    let hotkey = parse_hotkey(shortcut, false)?;
    validate_dictation_hotkey(&hotkey)?;
    Ok(hotkey.label())
}

pub fn command_binding_label(dictation: &str) -> Result<String, String> {
    let hotkey = parse_hotkey(dictation, false)?;
    validate_dictation_hotkey(&hotkey)?;
    Ok(hotkey.command_variant().label())
}

pub fn start_hotkey_monitor<R: Runtime + 'static>(app: &AppHandle<R>, store: &SessionStore) {
    if !store.mark_monitor_started() {
        return;
    }

    #[cfg(windows)]
    {
        let app = app.clone();
        thread::spawn(move || {
            monitor_loop(app);
        });
    }

    #[cfg(target_os = "macos")]
    {
        let app = app.clone();
        thread::spawn(move || {
            macos_hotkey::monitor_loop(app);
        });
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = app;
        let _ = store;
    }
}

#[cfg(windows)]
fn win_menu_mask(
    armed: &mut Option<VIRTUAL_KEY>,
    binding: &ModifierHotkey,
    next: ActiveMode,
    held: Option<VIRTUAL_KEY>,
) -> Option<INPUT> {
    let previous = armed.take();
    if !binding.win || held.is_none() {
        return None;
    }
    if next == ActiveMode::Idle {
        if previous != held {
            return None;
        }
    } else {
        *armed = held;
    }

    // As in PowerToys, an unmapped key-up marks Win as part of a shortcut.
    // Never release a real modifier or take focus back from another window.
    Some(INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(0xff),
                dwFlags: KEYEVENTF_KEYUP,
                ..Default::default()
            },
        },
    })
}

#[cfg(windows)]
fn monitor_loop<R: Runtime>(app: AppHandle<R>) {
    let mut current_mode = ActiveMode::Idle;
    let mut armed_win = None;

    loop {
        let session = app.state::<SessionStore>();
        let binding = parse_hotkey(&session.dictation_hotkey(), false).ok();
        let desired_mode = binding
            .as_ref()
            .map(detect_mode)
            .unwrap_or(ActiveMode::Idle);
        if desired_mode != current_mode {
            if let Some(binding) = binding {
                if let Some(mask) =
                    win_menu_mask(&mut armed_win, &binding, desired_mode, held_win_key())
                {
                    if unsafe { SendInput(&[mask], std::mem::size_of::<INPUT>() as i32) } != 1 {
                        log::warn!("Windows did not accept the shortcut menu mask");
                    }
                }
            }
            transition_mode(&app, current_mode, desired_mode);
            current_mode = desired_mode;
        }
        thread::sleep(Duration::from_millis(20));
    }
}

#[cfg(windows)]
fn detect_mode(dictation_hotkey: &ModifierHotkey) -> ActiveMode {
    let command_hotkey = dictation_hotkey.command_variant();

    if command_hotkey.is_down() {
        ActiveMode::Command
    } else if dictation_hotkey.is_down() {
        ActiveMode::Dictation
    } else {
        ActiveMode::Idle
    }
}

fn parse_hotkey(shortcut: &str, allow_alt: bool) -> Result<ModifierHotkey, String> {
    let mut hotkey = ModifierHotkey {
        ctrl: false,
        shift: false,
        win: false,
        alt: false,
    };

    for token in shortcut
        .split('+')
        .map(str::trim)
        .filter(|token| !token.is_empty())
    {
        match token.to_ascii_lowercase().as_str() {
            "ctrl" | "control" => hotkey.ctrl = true,
            "shift" => hotkey.shift = true,
            #[cfg(target_os = "macos")]
            "cmd" | "command" | "meta" | "super" | "win" | "windows" => hotkey.win = true,
            #[cfg(not(target_os = "macos"))]
            "win" | "windows" | "meta" | "super" => hotkey.win = true,
            #[cfg(target_os = "macos")]
            "option" if allow_alt => hotkey.alt = true,
            #[cfg(target_os = "macos")]
            "option" => return Err("Option is reserved for command mode.".to_string()),
            "alt" if allow_alt => hotkey.alt = true,
            #[cfg(target_os = "macos")]
            "alt" => return Err("Option is reserved for command mode.".to_string()),
            #[cfg(not(target_os = "macos"))]
            "alt" => return Err("Alt is reserved for command mode.".to_string()),
            _ => {
                #[cfg(target_os = "macos")]
                return Err(
                    "Use only Control, Shift, and Command for the dictation shortcut.".to_string(),
                );
                #[cfg(not(target_os = "macos"))]
                return Err(
                    "Use only Ctrl, Shift, and Windows for the dictation shortcut.".to_string(),
                );
            }
        }
    }

    Ok(hotkey)
}

fn validate_dictation_hotkey(hotkey: &ModifierHotkey) -> Result<(), String> {
    let count = usize::from(hotkey.ctrl) + usize::from(hotkey.shift) + usize::from(hotkey.win);

    if count < 2 {
        return Err("Choose at least two modifier keys.".to_string());
    }

    Ok(())
}

#[cfg(windows)]
fn is_key_down(vk: i32) -> bool {
    let state = unsafe { GetAsyncKeyState(vk) };
    (state as u16 & 0x8000) != 0
}

#[cfg(windows)]
fn is_ctrl_down() -> bool {
    is_key_down(VK_CONTROL.0 as i32)
}

#[cfg(windows)]
fn is_shift_down() -> bool {
    is_key_down(VK_SHIFT.0 as i32)
}

#[cfg(windows)]
fn is_win_down() -> bool {
    held_win_key().is_some()
}

#[cfg(windows)]
fn held_win_key() -> Option<VIRTUAL_KEY> {
    [VK_LWIN, VK_RWIN]
        .into_iter()
        .find(|key| is_key_down(key.0 as i32))
}

#[cfg(windows)]
pub(crate) fn modifier_held() -> bool {
    is_win_down() || is_ctrl_down() || is_shift_down() || is_alt_down()
}

#[cfg(windows)]
fn is_alt_down() -> bool {
    is_key_down(VK_MENU.0 as i32)
}

fn transition_mode<R: Runtime>(app: &AppHandle<R>, from: ActiveMode, to: ActiveMode) {
    if !app
        .state::<crate::meetings::Recorder>()
        .hotkey(to != ActiveMode::Idle)
    {
        return;
    }
    match from {
        ActiveMode::Dictation => emit_dictation_stop(app),
        ActiveMode::Command => emit_command_stop(app),
        ActiveMode::Idle => {}
    }

    match to {
        ActiveMode::Dictation => emit_dictation_start(app),
        ActiveMode::Command => emit_command_start(app),
        ActiveMode::Idle => {}
    }
}

fn emit_dictation_start<R: Runtime>(app: &AppHandle<R>) {
    let bindings = app.state::<SessionStore>().hotkey_bindings();
    let session = app.state::<SessionStore>();
    session.clear_dictation_target();
    let payload = match platform::get_focused_field() {
        Ok(field) => {
            session.set_dictation_target(field.clone());
            HotkeySessionEvent {
                mode: "dictation".to_string(),
                phase: "start".to_string(),
                shortcut: bindings.dictation,
                field: Some(field),
                error: None,
            }
        }
        Err(err) => HotkeySessionEvent {
            mode: "dictation".to_string(),
            phase: "start".to_string(),
            shortcut: bindings.dictation,
            field: None,
            error: Some(format!("{}: {}", err.code, err.message)),
        },
    };

    emit_hotkey_event(app, payload);
}

fn emit_dictation_stop<R: Runtime>(app: &AppHandle<R>) {
    let shortcut = app.state::<SessionStore>().hotkey_bindings().dictation;
    emit_hotkey_event(
        app,
        HotkeySessionEvent {
            mode: "dictation".to_string(),
            phase: "stop".to_string(),
            shortcut,
            field: None,
            error: None,
        },
    );
}

fn emit_command_start<R: Runtime>(app: &AppHandle<R>) {
    let shortcut = app.state::<SessionStore>().hotkey_bindings().command;
    emit_hotkey_event(
        app,
        HotkeySessionEvent {
            mode: "command".to_string(),
            phase: "start".to_string(),
            shortcut,
            field: None,
            error: None,
        },
    );
}

fn emit_command_stop<R: Runtime>(app: &AppHandle<R>) {
    let shortcut = app.state::<SessionStore>().hotkey_bindings().command;
    emit_hotkey_event(
        app,
        HotkeySessionEvent {
            mode: "command".to_string(),
            phase: "stop".to_string(),
            shortcut,
            field: None,
            error: None,
        },
    );
}

fn emit_hotkey_event<R: Runtime>(app: &AppHandle<R>, payload: HotkeySessionEvent) {
    if let Err(err) = app.emit(HOTKEY_EVENT, payload) {
        log::warn!("failed to emit hotkey session event: {err}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn win_shortcut_masks_start_on_both_sides_and_only_rearms_for_the_same_key() {
        let binding = parse_hotkey("Ctrl+Win", false).unwrap();
        for key in [VK_LWIN, VK_RWIN] {
            for mode in [ActiveMode::Dictation, ActiveMode::Command] {
                let mut armed = None;
                let event = win_menu_mask(&mut armed, &binding, mode, Some(key)).unwrap();
                let input = unsafe { event.Anonymous.ki };
                assert_eq!(input.wVk, VIRTUAL_KEY(0xff));
                assert_eq!(input.dwFlags, KEYEVENTF_KEYUP);
                assert_eq!(input.wScan, 0);
                // Ctrl released first. Mask once more while the original Win key is held.
                assert!(win_menu_mask(&mut armed, &binding, ActiveMode::Idle, Some(key)).is_some());
                assert!(win_menu_mask(&mut armed, &binding, ActiveMode::Idle, Some(key)).is_none());
                // Win released first. Do not send a late event.
                assert!(win_menu_mask(&mut armed, &binding, mode, Some(key)).is_some());
                assert!(win_menu_mask(&mut armed, &binding, ActiveMode::Idle, None).is_none());
                assert_eq!(armed, None);
            }
        }
    }

    #[cfg(windows)]
    #[test]
    fn win_shortcut_leaves_unrelated_keys_alone() {
        let binding = parse_hotkey("Ctrl+Win", false).unwrap();
        let mut armed = None;
        assert!(win_menu_mask(&mut armed, &binding, ActiveMode::Idle, Some(VK_LWIN)).is_none());
        assert!(win_menu_mask(&mut armed, &binding, ActiveMode::Dictation, None).is_none());
        armed = Some(VK_LWIN);
        assert!(win_menu_mask(&mut armed, &binding, ActiveMode::Idle, Some(VK_RWIN)).is_none());
        let binding = parse_hotkey("Ctrl+Shift", false).unwrap();
        assert!(
            win_menu_mask(&mut armed, &binding, ActiveMode::Dictation, Some(VK_LWIN)).is_none()
        );
    }

    #[test]
    fn normalizes_modifier_only_dictation_hotkeys() {
        #[cfg(not(target_os = "macos"))]
        {
            assert_eq!(
                normalize_dictation_hotkey_label(" win + ctrl ").unwrap(),
                "Ctrl+Win"
            );
            assert_eq!(
                normalize_dictation_hotkey_label("shift+ctrl").unwrap(),
                "Ctrl+Shift"
            );
        }

        #[cfg(target_os = "macos")]
        {
            assert_eq!(
                normalize_dictation_hotkey_label(" cmd + ctrl ").unwrap(),
                "Control+Command"
            );
            assert_eq!(
                normalize_dictation_hotkey_label("shift+control").unwrap(),
                "Control+Shift"
            );
            assert_eq!(
                normalize_dictation_hotkey_label("meta+control").unwrap(),
                "Control+Command"
            );
        }
    }

    #[test]
    fn rejects_invalid_dictation_hotkeys() {
        assert!(normalize_dictation_hotkey_label("Ctrl").is_err());
        assert!(normalize_dictation_hotkey_label("Ctrl+Alt").is_err());
        assert!(normalize_dictation_hotkey_label("Ctrl+A").is_err());
    }

    #[test]
    fn derives_command_binding_from_dictation_binding() {
        #[cfg(not(target_os = "macos"))]
        {
            assert_eq!(command_binding_label("Ctrl+Win").unwrap(), "Ctrl+Win+Alt");
            assert_eq!(
                command_binding_label("Ctrl+Shift").unwrap(),
                "Ctrl+Shift+Alt"
            );
        }

        #[cfg(target_os = "macos")]
        {
            assert_eq!(
                command_binding_label("Control+Command").unwrap(),
                "Control+Command+Option"
            );
            assert_eq!(
                command_binding_label("Control+Shift").unwrap(),
                "Control+Shift+Option"
            );
        }
    }

    fn focused_field(stable_id: &str) -> FocusedFieldInfo {
        FocusedFieldInfo {
            window_title: String::new(),
            control_name: String::new(),
            control_type: "Edit".to_string(),
            control_type_id: 50004,
            automation_id: String::new(),
            framework_id: String::new(),
            class_name: String::new(),
            current_value: String::new(),
            native_window_handle: 0,
            stable_id: stable_id.to_string(),
        }
    }

    #[test]
    fn dictation_target_can_be_cleared_after_failed_capture() {
        let session = SessionStore::default();
        session.set_dictation_target(focused_field("previous"));

        session.clear_dictation_target();

        assert!(session.get_dictation_target().is_none());
    }

    #[test]
    fn dictation_target_is_consumed_once_for_insertion() {
        let session = SessionStore::default();
        session.set_dictation_target(focused_field("captured"));

        let captured = session
            .take_dictation_target()
            .expect("captured target should be available once");

        assert_eq!(captured.stable_id, "captured");
        assert!(session.take_dictation_target().is_none());
    }
}
