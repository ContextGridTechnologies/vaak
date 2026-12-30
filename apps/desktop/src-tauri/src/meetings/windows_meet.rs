//! Read-only. Inspect known browser or desktop call controls in a single window.
pub(super) use super::detection::Observation;
use super::{
    detection::{decide, fingerprint, page, Page, ScanTrace, Surface, LEAVE},
    MeetBrowser, Provider,
};
use std::path::PathBuf;
use windows::{
    core::{Result, PWSTR, VARIANT},
    Win32::{
        Foundation::{CloseHandle, HWND, POINT, RECT},
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
                COINIT_MULTITHREADED,
            },
            Threading::{
                OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT,
                PROCESS_QUERY_LIMITED_INFORMATION,
            },
        },
        UI::{Accessibility::*, WindowsAndMessaging::*},
    },
};

pub(super) fn scan() -> Observation {
    foreground(&mut ScanTrace::default())
}

fn foreground(trace: &mut ScanTrace) -> Observation {
    let window = unsafe { GetForegroundWindow() };
    let result = inspect_window(window.0, trace);
    if unsafe { GetForegroundWindow() } == window {
        result
    } else {
        trace.stage = "focus_changed";
        Observation::Unknown
    }
}

// Discovery may follow a call already seen in front when the user switches apps.
// Picker verification still requires the actual foreground window via scan().
pub(super) fn discover(previous: Option<(isize, u64)>, trace: &mut ScanTrace) -> Observation {
    let foreground = foreground(trace);
    if matches!(foreground, Observation::Other { .. } | Observation::Unknown) {
        if let Some((window, expected)) = previous {
            if unsafe { GetForegroundWindow() }.0 != window {
                let mut prior = ScanTrace {
                    tracked: true,
                    ..Default::default()
                };
                let observed = inspect_window(window, &mut prior);
                if !matches!(observed, Observation::Other { .. })
                    && !matches!(observed, Observation::Active { key, .. } if key != expected)
                {
                    *trace = prior;
                    return observed;
                }
            }
        }
    }
    foreground
}

pub(super) fn scan_window(window: isize) -> Observation {
    inspect_window(window, &mut ScanTrace::default())
}

fn inspect_window(window: isize, trace: &mut ScanTrace) -> Observation {
    trace.stage = "window_unavailable";
    let hwnd = HWND(window);
    let Some(pid) = window_pid(hwnd) else {
        return Observation::Unknown;
    };
    let Some(image) = process_image(pid) else {
        return Observation::Unknown;
    };
    let browser = browser_image(&image);
    let native = if browser.is_none() {
        desktop_image(&image)
    } else {
        None
    };
    trace.browser = browser;
    trace.provider = native;
    trace.stage = "unsupported_window";
    let renderer = match browser {
        Some(_)
            if is_class(hwnd, "Chrome_WidgetWin_1")
                && unsafe { GetAncestor(hwnd, GA_ROOTOWNER) } == hwnd =>
        {
            let Some(child) = selected_renderer(hwnd, pid) else {
                trace.stage = "renderer_unavailable";
                // A cold Chromium window can expose only its compositor until a
                // client asks for accessibility. Wake the browser tree once per
                // attempt. Never use that tree to approve a tab or a recording.
                if !trace.tracked && unsafe { GetForegroundWindow() } == hwnd {
                    trace.warmed = prime_browser(hwnd);
                }
                return Observation::Unknown;
            };
            child
        }
        None if native.is_some() => hwnd,
        _ => return Observation::Unknown,
    };
    // Only enter UIA on the polling thread, and release every interface before leaving COM.
    unsafe {
        trace.stage = "automation_unavailable";
        if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
            return Observation::Unknown;
        }
        let result = inspect(hwnd, renderer, pid, browser, native, trace);
        CoUninitialize();
        if window_pid(hwnd) != Some(pid)
            || (browser.is_some() && selected_renderer(hwnd, pid) != Some(renderer))
        {
            trace.stage = "renderer_changed";
            return Observation::Unknown;
        }
        result.unwrap_or(Observation::Unknown)
    }
}

fn automation() -> Result<IUIAutomation2> {
    unsafe {
        let uia: IUIAutomation2 = CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
        uia.SetConnectionTimeout(500)?;
        uia.SetTransactionTimeout(500)?;
        Ok(uia)
    }
}

fn prime_browser(hwnd: HWND) -> bool {
    unsafe {
        if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
            return false;
        }
        let ready = automation()
            .and_then(|uia| {
                let toolbar = uia.CreatePropertyCondition(
                    UIA_AutomationIdPropertyId,
                    &VARIANT::from("view_1000"),
                )?;
                uia.ElementFromHandle(hwnd)?
                    .FindFirst(TreeScope_Descendants, &toolbar)?;
                Ok(())
            })
            .is_ok();
        CoUninitialize();
        ready
    }
}

fn is_class(hwnd: HWND, name: &str) -> bool {
    let mut class = [0u16; 64];
    let n = unsafe { GetClassNameW(hwnd, &mut class) } as usize;
    class[..n].iter().copied().eq(name.encode_utf16())
}

fn window_pid(hwnd: HWND) -> Option<u32> {
    let mut pid = 0;
    unsafe {
        if hwnd.0 == 0
            || !IsWindowVisible(hwnd).as_bool()
            || IsIconic(hwnd).as_bool()
            || GetAncestor(hwnd, GA_ROOT) != hwnd
        {
            return None;
        }
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
    }
    (pid != 0).then_some(pid)
}

// Chromium can mark several tabs both visible and focused in UIA. Hit-test only the
// browser's own child windows, even when Vaak covers it. Reject split surfaces.
fn selected_renderer(hwnd: HWND, pid: u32) -> Option<HWND> {
    let mut bounds = RECT::default();
    let mut owner = 0;
    unsafe {
        GetClientRect(hwnd, &mut bounds).ok()?;
        let hit = |x| {
            ChildWindowFromPointEx(
                hwnd,
                POINT {
                    x,
                    y: bounds.bottom / 2,
                },
                CWP_SKIPINVISIBLE,
            )
        };
        let child = hit(bounds.right / 2);
        if child.0 == 0
            || child == hwnd
            || !is_class(child, "Chrome_RenderWidgetHostHWND")
            || child != hit(bounds.right / 4)
            || child != hit(bounds.right / 4 * 3)
        {
            return None;
        }
        GetWindowThreadProcessId(child, Some(&mut owner));
        (owner == pid).then_some(child)
    }
}

fn process_image(pid: u32) -> Option<String> {
    let mut path = [0u16; 1024];
    let mut len = path.len() as u32;
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let result = QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_FORMAT(0),
            PWSTR(path.as_mut_ptr()),
            &mut len,
        );
        let _ = CloseHandle(process);
        result.ok()?;
    }
    String::from_utf16(&path[..len as usize]).ok()
}

pub(super) fn browser_process(pid: u32) -> Option<MeetBrowser> {
    browser_image(&process_image(pid)?)
}

fn browser_image(image: &str) -> Option<MeetBrowser> {
    [
        "ProgramW6432",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "LOCALAPPDATA",
    ]
    .into_iter()
    .filter_map(std::env::var_os)
    .map(PathBuf::from)
    .filter(|root| root.is_absolute())
    .find_map(|root| installed_browser(&root, image))
}

fn installed_browser(root: &std::path::Path, image: &str) -> Option<MeetBrowser> {
    // BrowserOS also ships a chrome.exe. The executable name alone is insufficient.
    [
        (r"Google\Chrome\Application\chrome.exe", MeetBrowser::Chrome),
        (r"Microsoft\Edge\Application\msedge.exe", MeetBrowser::Edge),
    ]
    .into_iter()
    .find_map(|(relative, browser)| {
        root.join(relative)
            .to_str()?
            .eq_ignore_ascii_case(image)
            .then_some(browser)
    })
}

fn desktop_image(image: &str) -> Option<Provider> {
    [
        "ProgramW6432",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "APPDATA",
        "LOCALAPPDATA",
    ]
    .into_iter()
    .filter_map(|var| {
        let root = PathBuf::from(std::env::var_os(var)?);
        root.is_absolute()
            .then_some((root, var.starts_with("Program")))
    })
    .find_map(|(root, packaged)| installed_desktop(&root, image, packaged))
}

fn installed_desktop(root: &std::path::Path, image: &str, packaged: bool) -> Option<Provider> {
    if root
        .join(r"Zoom\bin\Zoom.exe")
        .to_str()?
        .eq_ignore_ascii_case(image)
    {
        return Some(Provider::Zoom);
    }
    if !packaged {
        return None;
    }
    let path = std::path::Path::new(image);
    let package = path.parent()?;
    let name = package.file_name()?.to_str()?.to_ascii_lowercase();
    (path.file_name()?.eq_ignore_ascii_case("ms-teams.exe")
        && package
            .parent()?
            .to_str()?
            .eq_ignore_ascii_case(root.join("WindowsApps").to_str()?)
        && name.starts_with("msteams_")
        && name.ends_with("__8wekyb3d8bbwe"))
    .then_some(Provider::Teams)
}

fn document_page(doc: &IUIAutomationElement, surface: Surface) -> Result<Option<Page>> {
    // Value is the document URL. Never use the focus helper's fallback to reading document text.
    unsafe {
        let available = doc.GetCurrentPropertyValue(UIA_IsValuePatternAvailablePropertyId)?;
        let value = if bool::try_from(&available)? {
            doc.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)?
                .CurrentValue()?
        } else {
            doc.GetCurrentPatternAs::<IUIAutomationLegacyIAccessiblePattern>(
                UIA_LegacyIAccessiblePatternId,
            )?
            .CurrentValue()?
        };
        Ok(page(&value.to_string(), surface))
    }
}

// Chromium can keep returning the old Document.Value after history.pushState.
// Only corroborate an already recognized call route, never infer one from typed text.
fn address_matches(
    uia: &IUIAutomation2,
    surface: Surface,
    browser: MeetBrowser,
    provider: Provider,
    key: u64,
) -> Result<bool> {
    unsafe {
        let control = |root: &IUIAutomationElement, id: &str, kind: UIA_CONTROLTYPE_ID| {
            let name =
                uia.CreatePropertyCondition(UIA_AutomationIdPropertyId, &VARIANT::from(id))?;
            let ty =
                uia.CreatePropertyCondition(UIA_ControlTypePropertyId, &VARIANT::from(kind.0))?;
            root.FindFirst(TreeScope_Descendants, &uia.CreateAndCondition(&name, &ty)?)
        };
        let window = uia.ElementFromHandle(HWND(surface.0))?;
        let toolbar = control(&window, "view_1000", UIA_ToolBarControlTypeId)?;
        let id = match browser {
            MeetBrowser::Chrome => "view_1012",
            MeetBrowser::Edge => "view_1017",
        };
        let address = control(&toolbar, id, UIA_EditControlTypeId)?;
        if address.CurrentProcessId()? as u32 != surface.1
            || address.CurrentIsOffscreen()?.as_bool()
            || address.CurrentHasKeyboardFocus()?.as_bool()
        {
            return Ok(false);
        }
        let value = address
            .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)?
            .CurrentValue()?
            .to_string();
        let url = if !value.contains("://") {
            format!("https://{value}")
        } else {
            value
        };
        Ok(page(&url, surface) == Some(Page::Call(provider, key)))
    }
}

// Desktop clients and the Teams web shell can reuse a window across calls.
// Bind actions to the live Leave control as well as the window, without reading a title.
fn control_id(element: &IUIAutomationElement) -> Option<Vec<i32>> {
    use windows::Win32::System::Ole::{
        SafeArrayDestroy, SafeArrayGetDim, SafeArrayGetElement, SafeArrayGetElemsize,
        SafeArrayGetLBound, SafeArrayGetUBound,
    };
    unsafe {
        let ids = element.GetRuntimeId().ok()?;
        if ids.is_null() {
            return None;
        }
        let read = || {
            if SafeArrayGetDim(ids) != 1 || SafeArrayGetElemsize(ids) != 4 {
                return None;
            }
            let first = SafeArrayGetLBound(ids, 1).ok()?;
            let last = SafeArrayGetUBound(ids, 1).ok()?;
            if !(0..64).contains(&last.checked_sub(first)?) {
                return None;
            }
            (first..=last)
                .map(|i| {
                    let mut id = 0i32;
                    SafeArrayGetElement(ids, &i, std::ptr::addr_of_mut!(id).cast()).ok()?;
                    Some(id)
                })
                .collect()
        };
        let value = read();
        let _ = SafeArrayDestroy(ids);
        value
    }
}

fn inspect(
    hwnd: HWND,
    renderer: HWND,
    pid: u32,
    browser: Option<MeetBrowser>,
    native: Option<Provider>,
    trace: &mut ScanTrace,
) -> Result<Observation> {
    unsafe {
        let uia = automation()?;
        trace.stage = "automation_root";
        let surface = (hwnd.0, pid, renderer.0);
        let root = uia.ElementFromHandle(renderer)?;
        if root.CurrentProcessId()? as u32 != pid {
            return Ok(Observation::Unknown);
        }
        if let Some(provider) = native {
            trace.stage = "controls";
            return controls(
                &uia,
                &root,
                provider,
                None,
                hwnd.0,
                fingerprint((provider, surface)),
            );
        }
        let Some(browser) = browser else {
            return Ok(Observation::Unknown);
        };
        trace.stage = "document_query";
        let document = uia.CreatePropertyCondition(
            UIA_ControlTypePropertyId,
            &VARIANT::from(UIA_DocumentControlTypeId.0),
        )?;
        let visible =
            uia.CreatePropertyCondition(UIA_IsOffscreenPropertyId, &VARIANT::from(false))?;
        let docs = root.FindAll(
            TreeScope_Subtree,
            &uia.CreateAndCondition(&document, &visible)?,
        )?;
        let count = docs.Length()?;
        if count != 1 {
            trace.stage = if count == 0 {
                "document_missing"
            } else {
                "multiple_documents"
            };
            return Ok(Observation::Unknown);
        }
        trace.stage = "document_route";
        let doc = docs.GetElement(0)?;
        let (provider, key) = match document_page(&doc, surface)? {
            Some(Page::Call(provider, key)) => (provider, key),
            Some(Page::Other) => return Ok(Observation::Other { browser }),
            None => return Ok(Observation::Unknown),
        };

        trace.provider = Some(provider);
        trace.stage = "controls_query";
        let observation = controls(&uia, &doc, provider, Some(browser), hwnd.0, key)?;
        trace.stage = "document_changed";
        if doc.CurrentIsOffscreen()?.as_bool()
            || document_page(&doc, surface)? != Some(Page::Call(provider, key))
        {
            return Ok(Observation::Unknown);
        }
        trace.stage = "address_unavailable";
        if !address_matches(&uia, surface, browser, provider, key)? {
            trace.stage = "address_unconfirmed";
            return Ok(Observation::Unknown);
        }
        trace.stage = "controls";
        Ok(observation)
    }
}

fn controls(
    uia: &IUIAutomation2,
    root: &IUIAutomationElement,
    provider: Provider,
    browser: Option<MeetBrowser>,
    window: isize,
    scope: u64,
) -> Result<Observation> {
    unsafe {
        // Filter by exact button names in UIA. No chat, title, account or participant reads.
        let names = provider
            .labels()
            .map(|name| {
                uia.CreatePropertyCondition(UIA_NamePropertyId, &VARIANT::from(name))
                    .map(Some)
            })
            .collect::<Result<Vec<_>>>()?;
        let named = uia.CreateOrConditionFromNativeArray(&names)?;
        let button = uia.CreatePropertyCondition(
            UIA_ControlTypePropertyId,
            &VARIANT::from(UIA_ButtonControlTypeId.0),
        )?;
        let cache = uia.CreateCacheRequest()?;
        cache.AddProperty(UIA_NamePropertyId)?;
        cache.AddProperty(UIA_IsEnabledPropertyId)?;
        cache.AddProperty(UIA_IsOffscreenPropertyId)?;
        let buttons = root.FindAllBuildCache(
            TreeScope_Descendants,
            &uia.CreateAndCondition(&button, &named)?,
            &cache,
        )?;
        let count = buttons.Length()?;
        if !(1..=2).contains(&count) {
            return Ok(Observation::Unknown);
        }
        let mut matches = Vec::new();
        let mut leave_id = None;
        for i in 0..count {
            let element = buttons.GetElement(i)?;
            let name = element.CachedName()?.to_string();
            // Meet can auto-hide the in-call toolbar. Post-call controls must be on-screen.
            if !element.CachedIsEnabled()?.as_bool()
                || (!(provider == Provider::Meet && LEAVE.contains(&name.as_str()))
                    && element.CachedIsOffscreen()?.as_bool())
            {
                return Ok(Observation::Unknown);
            }
            if provider != Provider::Meet && provider.leave().contains(&name.as_str()) {
                leave_id = control_id(&element);
            }
            matches.push(name);
        }
        Ok(decide(
            provider,
            browser,
            window,
            scope,
            leave_id.as_deref(),
            &matches,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_clients_require_installed_paths() {
        let root = std::path::Path::new(r"C:\Program Files");
        let teams = r"C:\Program Files\WindowsApps\MSTeams_26334.1708.5530.6563_x64__8wekyb3d8bbwe\ms-teams.exe";
        assert_eq!(installed_desktop(root, teams, true), Some(Provider::Teams));
        assert_eq!(installed_desktop(root, teams, false), None);
        assert_eq!(
            installed_desktop(root, r"C:\Program Files\Zoom\bin\Zoom.exe", false),
            Some(Provider::Zoom)
        );
        assert_eq!(
            installed_desktop(root, r"C:\Program Files\Other\Zoom.exe", true),
            None
        );
        assert_eq!(
            installed_desktop(root, &teams.replace("8wekyb3d8bbwe", "fake"), true),
            None
        );
        assert_eq!(
            installed_desktop(
                root,
                &teams.replace("ms-teams.exe", "msedgewebview2.exe"),
                true
            ),
            None
        );
    }

    #[test]
    fn only_standard_browser_images() {
        let root = std::path::Path::new(r"C:\Program Files");
        assert!(matches!(
            installed_browser(
                root,
                r"C:\Program Files\Google\Chrome\Application\chrome.exe"
            ),
            Some(MeetBrowser::Chrome)
        ));
        assert!(matches!(
            installed_browser(
                root,
                r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"
            ),
            Some(MeetBrowser::Edge)
        ));
        assert!(
            installed_browser(root, r"C:\Program Files\BrowserOS\Application\chrome.exe").is_none()
        );
    }
}
