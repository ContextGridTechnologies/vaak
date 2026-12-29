//! Hint only. A capture session identifies a process, never a tab or a call.
use super::{windows_audio::Apartment, windows_meet::browser_process, MeetBrowser};
use windows::{
    core::{Interface, HRESULT},
    Win32::{
        Foundation::{CloseHandle, S_OK, WAIT_TIMEOUT},
        Media::Audio::*,
        System::{
            Com::{CoCreateInstance, CLSCTX_ALL},
            Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE},
        },
    },
};

pub(super) fn browser_using_mic() -> Option<MeetBrowser> {
    let _com = Apartment::enter().ok()?;
    let mut owner = None;
    let mut candidate = None;
    unsafe {
        let devices: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
        let inputs = devices
            .EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE)
            .ok()?;
        for i in 0..inputs.GetCount().ok()? {
            let input = inputs.Item(i).ok()?;
            let manager: IAudioSessionManager2 = input.Activate(CLSCTX_ALL, None).ok()?;
            let sessions = manager.GetSessionEnumerator().ok()?;
            for j in 0..sessions.GetCount().ok()? {
                let session = sessions.GetSession(j).ok()?;
                if session.GetState().ok()? != AudioSessionStateActive {
                    continue;
                }
                let control: IAudioSessionControl2 = session.cast().ok()?;
                let mut pid = 0;
                // The generated GetProcessId wrapper discards the success code that
                // distinguishes a shared session from a single process.
                let status = (control.vtable().GetProcessId)(control.as_raw(), &mut pid);
                consider(&mut owner, status, pid, browser_process)?;
                if owner.is_some_and(|(id, _)| id == pid) {
                    candidate = Some(session);
                }
            }
        }

        // An enumerated session can stop or outlive its process during the scan.
        let (pid, browser) = owner?;
        let process = OpenProcess(PROCESS_SYNCHRONIZE, false, pid).ok()?;
        let active = candidate
            .as_ref()
            .is_some_and(|s| s.GetState().ok() == Some(AudioSessionStateActive))
            && WaitForSingleObject(process, 0) == WAIT_TIMEOUT;
        let _ = CloseHandle(process);
        active.then_some(browser)
    }
}

fn consider(
    owner: &mut Option<(u32, MeetBrowser)>,
    status: HRESULT,
    pid: u32,
    identify: impl FnOnce(u32) -> Option<MeetBrowser>,
) -> Option<()> {
    if status != S_OK || pid == 0 {
        return None;
    }
    if pid != std::process::id() {
        if let Some(browser) = identify(pid) {
            let next = (pid, browser);
            if owner.is_some_and(|previous| previous != next) {
                return None;
            }
            *owner = Some(next);
        }
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use MeetBrowser::{Chrome, Edge};

    #[test]
    fn ignore_self_and_unrecognized_apps_and_reject_shared_or_invalid_sessions() {
        let mut owner = None;
        let never = |_| panic!("unexpected process lookup");
        assert!(consider(&mut owner, S_OK, std::process::id(), never).is_some());
        assert!(consider(&mut owner, S_OK, 1, |_| None).is_some());
        assert!(consider(&mut owner, HRESULT(1), 1, never).is_none());
        assert!(consider(&mut owner, HRESULT(-1), 1, never).is_none());
        assert!(consider(&mut owner, S_OK, 0, never).is_none());
        assert!(owner.is_none());
    }

    #[test]
    fn only_one_browser_process_can_own_the_hint() {
        let mut owner = None;
        for _ in 0..2 {
            assert!(consider(&mut owner, S_OK, 1, |_| Some(Chrome)).is_some());
        }
        assert_eq!(owner, Some((1, Chrome)));
        assert!(consider(&mut owner, S_OK, 2, |_| Some(Chrome)).is_none());
        assert!(consider(&mut owner, S_OK, 2, |_| Some(Edge)).is_none());
    }
}
