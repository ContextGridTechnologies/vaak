use std::path::Path;

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Window {
    pub hwnd: isize,
    pub pid: u32,
    pub title: String,
    pub image: String,
    pub app_id: Option<String>,
}

impl Window {
    pub fn name(&self) -> &str {
        Path::new(&self.image)
            .file_stem()
            .and_then(|v| v.to_str())
            .unwrap_or_default()
    }

    pub fn matches_app(&self, app: &str) -> bool {
        let app = app.trim();
        let app_id = app.strip_prefix("shell:AppsFolder\\").unwrap_or(app);
        if self
            .app_id
            .as_ref()
            .is_some_and(|id| id.eq_ignore_ascii_case(app_id))
        {
            return true;
        }
        let path = Path::new(app);
        if path.components().count() > 1 {
            return self.image.eq_ignore_ascii_case(app);
        }
        let name = self.name();
        !app.is_empty()
            && (name.eq_ignore_ascii_case(app)
                || format!("{name}.exe").eq_ignore_ascii_case(app)
                || (name.eq_ignore_ascii_case("CalculatorApp")
                    && matches!(
                        app.to_ascii_lowercase().as_str(),
                        "calc" | "calc.exe" | "calculator"
                    )))
    }
}

#[cfg(windows)]
pub(super) use win32::{foreground, visible_windows};

#[cfg(not(windows))]
pub(super) fn foreground() -> Option<Window> {
    None
}

#[cfg(not(windows))]
pub(super) fn visible_windows() -> Vec<Window> {
    Vec::new()
}

#[cfg(windows)]
mod win32 {
    use super::Window;
    use windows::core::{w, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, BOOL, HWND, LPARAM};
    use windows::Win32::Storage::Packaging::Appx::GetApplicationUserModelId;
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, FindWindowExW, GetForegroundWindow, GetWindowTextLengthW, GetWindowTextW,
        GetWindowThreadProcessId, IsWindowVisible,
    };

    fn process_id(hwnd: HWND) -> u32 {
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        pid
    }

    fn image_and_id(pid: u32) -> Option<(String, Option<String>)> {
        let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
        let mut image = [0u16; 1024];
        let mut size = image.len() as u32;
        let mut id = [0u16; 256];
        let mut len = id.len() as u32;
        let (path_result, id_result) = unsafe {
            let path = QueryFullProcessImageNameW(
                process,
                PROCESS_NAME_FORMAT(0),
                PWSTR(image.as_mut_ptr()),
                &mut size,
            );
            let app = GetApplicationUserModelId(process, &mut len, PWSTR(id.as_mut_ptr()));
            let _ = CloseHandle(process);
            (path, app)
        };
        path_result.ok()?;
        let app_id = (id_result.is_ok() && len > 1)
            .then(|| String::from_utf16_lossy(&id[..len as usize - 1]));
        Some((String::from_utf16_lossy(&image[..size as usize]), app_id))
    }

    fn identify(hwnd: HWND) -> Option<Window> {
        if hwnd.0 == 0 || !unsafe { IsWindowVisible(hwnd) }.as_bool() {
            return None;
        }
        let len = unsafe { GetWindowTextLengthW(hwnd) };
        if len <= 0 {
            return None;
        }
        let mut text = vec![0u16; len as usize + 1];
        let n = unsafe { GetWindowTextW(hwnd, &mut text) };
        if n != len {
            return None;
        }
        let title = String::from_utf16_lossy(&text[..n as usize]);
        let mut pid = process_id(hwnd);
        let (mut image, mut app_id) = image_and_id(pid)?;
        // Packaged apps such as Calculator can share a top-level ApplicationFrameHost.
        if image
            .to_ascii_lowercase()
            .ends_with("\\applicationframehost.exe")
        {
            let child = unsafe {
                FindWindowExW(
                    hwnd,
                    HWND::default(),
                    w!("Windows.UI.Core.CoreWindow"),
                    None,
                )
            };
            if child.0 == 0 {
                return None;
            }
            pid = process_id(child);
            (image, app_id) = image_and_id(pid)?;
        }
        let window = Window {
            hwnd: hwnd.0,
            pid,
            title,
            image,
            app_id,
        };
        if pid == std::process::id()
            || super::super::is_protected_window_title(&window.title)
            || super::super::is_protected_window_title(window.name())
        {
            return None;
        }
        Some(window)
    }

    pub(crate) fn foreground() -> Option<Window> {
        let hwnd = unsafe { GetForegroundWindow() };
        let window = identify(hwnd)?;
        (unsafe { GetForegroundWindow() } == hwnd).then_some(window)
    }

    pub(crate) fn visible_windows() -> Vec<Window> {
        unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> BOOL {
            // EnumWindows calls this synchronously on the owning thread.
            let handles = unsafe { &mut *(data.0 as *mut Vec<HWND>) };
            handles.push(hwnd);
            BOOL(1)
        }
        let mut handles = Vec::<HWND>::new();
        let data = LPARAM((&mut handles as *mut Vec<HWND>) as isize);
        if unsafe { EnumWindows(Some(collect), data) }.is_err() {
            return Vec::new();
        }
        handles.into_iter().filter_map(identify).collect()
    }
}
