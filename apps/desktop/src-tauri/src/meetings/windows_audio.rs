use super::{Device, Input, Native, RATE};
use std::{
    path::Path,
    sync::{mpsc, OnceLock},
    time::Duration,
};
use windows::{
    core::HSTRING,
    Win32::{
        Devices::FunctionDiscovery::PKEY_Device_FriendlyName,
        Foundation::{HANDLE, HWND},
        Media::{
            Audio::*,
            Multimedia::{mciSendStringW, MCIERR_FILENAME_REQUIRED, MCIERR_INVALID_DEVICE_NAME},
        },
        System::{Com::*, StationsAndDesktops::*},
    },
};

pub(super) struct Apartment;
impl Apartment {
    pub(super) fn enter() -> Native<Self> {
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
        }
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

fn endpoint_id(device: &IMMDevice) -> Native<String> {
    unsafe {
        let ptr = device.GetId()?;
        let id = ptr.to_string();
        CoTaskMemFree(Some(ptr.0.cast()));
        Ok(id?)
    }
}

// Restrict even a forged device ID to currently active capture endpoints.
fn microphones() -> Native<Vec<(Device, IMMDevice)>> {
    unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let endpoints = enumerator.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE)?;
        let preferred = |role| {
            enumerator
                .GetDefaultAudioEndpoint(eCapture, role)
                .ok()
                .and_then(|device| endpoint_id(&device).ok())
        };
        let default = preferred(eConsole);
        let communications = preferred(eCommunications);
        let mut devices = vec![];
        for i in 0..endpoints.GetCount()? {
            let device = endpoints.Item(i)?;
            let id = endpoint_id(&device)?;
            let name = device
                .OpenPropertyStore(STGM_READ)?
                .GetValue(&PKEY_Device_FriendlyName)?
                .to_string();
            let is_default = default.as_ref() == Some(&id);
            let is_communications = communications.as_ref() == Some(&id);
            devices.push((
                Device {
                    id,
                    name,
                    is_default,
                    is_communications,
                },
                device,
            ));
        }
        Ok(devices)
    }
}

pub fn devices() -> Native<Vec<Device>> {
    let _com = Apartment::enter()?;
    Ok(microphones()?.into_iter().map(|(d, _)| d).collect())
}

struct Stream {
    capture: IAudioCaptureClient,
    client: IAudioClient,
    first: bool,
}

impl Drop for Stream {
    fn drop(&mut self) {
        unsafe {
            let _ = self.client.Stop();
        }
    }
}

pub struct Microphone {
    stream: Option<Stream>,
    endpoint: IMMDevice,
    _com: Apartment,
}

impl Microphone {
    pub fn select(id: &str) -> Native<Self> {
        let com = Apartment::enter()?;
        let (_, endpoint) = microphones()?
            .into_iter()
            .find(|(d, _)| d.id == id)
            .ok_or("The selected microphone is unavailable. Select it again.")?;
        Ok(Self {
            stream: None,
            endpoint,
            _com: com,
        })
    }
}

impl Input for Microphone {
    fn check(&self) -> Native<()> {
        // A locked session or secure desktop must never keep a hidden recording alive.
        unsafe {
            let desk = OpenInputDesktop(Default::default(), false, DESKTOP_READOBJECTS)
                .map_err(|_| "Recording stopped because the desktop is unavailable.")?;
            let mut name = [0u16; 64];
            let result = GetUserObjectInformationW(
                HANDLE(desk.0),
                UOI_NAME,
                Some(name.as_mut_ptr().cast()),
                std::mem::size_of_val(&name) as u32,
                None,
            );
            let _ = CloseDesktop(desk);
            let n = name.iter().position(|v| *v == 0).unwrap_or(name.len());
            if result.is_err()
                || !String::from_utf16_lossy(&name[..n]).eq_ignore_ascii_case("Default")
            {
                return Err("Recording stopped because the desktop was locked or changed.".into());
            }
            let mut state = 0;
            if self.endpoint.GetState(&mut state).0 != 0 || state != DEVICE_STATE_ACTIVE.0 {
                return Err("The selected microphone disconnected.".into());
            }
        }
        Ok(())
    }

    fn prepare(&mut self) -> Native<()> {
        self.check()?;
        let format = WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_PCM as u16,
            nChannels: 1,
            nSamplesPerSec: RATE as u32,
            nAvgBytesPerSec: RATE as u32 * 2,
            nBlockAlign: 2,
            wBitsPerSample: 16,
            cbSize: 0,
        };
        unsafe {
            let client: IAudioClient = self.endpoint.Activate(CLSCTX_ALL, None)?;
            client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                2_000_000,
                0,
                &format,
                None,
            )?;
            let capture = client.GetService()?;
            self.stream = Some(Stream {
                capture,
                client,
                first: true,
            });
        }
        Ok(())
    }

    fn enable(&mut self, enabled: bool) -> Native<()> {
        if enabled {
            let stream = self.stream.as_ref().ok_or("Microphone is not ready.")?;
            unsafe {
                stream.client.Start()?;
            }
        } else {
            self.stream = None;
        }
        Ok(())
    }

    fn packet(&mut self) -> Native<Option<Vec<u8>>> {
        let stream = self.stream.as_mut().ok_or("Microphone is closed.")?;
        unsafe {
            if stream.capture.GetNextPacketSize()? == 0 {
                return Ok(None);
            }
            let mut ptr = std::ptr::null_mut();
            let (mut n, mut flags) = (0, 0);
            stream
                .capture
                .GetBuffer(&mut ptr, &mut n, &mut flags, None, None)?;
            let silent = flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0;
            let gap = flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY.0 as u32 != 0;
            let packet = if n == 0 || n > RATE as u32 || (gap && !stream.first) {
                None
            } else if silent {
                Some(vec![0; n as usize * 2])
            } else if ptr.is_null() {
                None
            } else {
                // PCM16 mono. Copy before release on the same worker and write only afterwards.
                Some(std::slice::from_raw_parts(ptr, n as usize * 2).to_vec())
            };
            stream.capture.ReleaseBuffer(n)?;
            stream.first = false;
            if packet.is_none() {
                return Err("Microphone audio was interrupted.".into());
            }
            Ok(packet)
        }
    }
}

// Playback is explicitly authorized per recording. Pin the Windows default
// render endpoint for this file. Never jump to a new device without a new click.
pub(super) struct ComputerOutput {
    stream: Option<Stream>,
    format: Option<super::computer_audio::Downmix>,
    device: IMMDevice,
    id: String,
    enumerator: IMMDeviceEnumerator,
}

impl ComputerOutput {
    pub(super) fn select() -> Native<Self> {
        unsafe {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let device = enumerator
                .GetDefaultAudioEndpoint(eRender, eMultimedia)
                .map_err(|_| {
                    "No Windows audio output. Connect speakers or headphones and try again."
                })?;
            let id = endpoint_id(&device)?;
            Ok(Self {
                stream: None,
                format: None,
                device,
                id,
                enumerator,
            })
        }
    }
}

impl Input for ComputerOutput {
    fn check(&self) -> Native<()> {
        let current = unsafe {
            self.enumerator
                .GetDefaultAudioEndpoint(eRender, eMultimedia)
        };
        if current
            .ok()
            .and_then(|device| endpoint_id(&device).ok())
            .as_deref()
            != Some(self.id.as_str())
        {
            return Err(
                "Windows audio output changed. Check your speakers and start a new recording."
                    .into(),
            );
        }
        Ok(())
    }

    fn prepare(&mut self) -> Native<()> {
        self.check()?;
        unsafe {
            let client: IAudioClient = self.device.Activate(CLSCTX_ALL, None)?;
            let raw = client.GetMixFormat()?;
            if raw.is_null() {
                return Err("Windows did not provide an output format.".into());
            }
            let format = *raw;
            let tag = match format.wFormatTag {
                0xfffe if format.cbSize >= 22 => {
                    let subtype = (*raw.cast::<WAVEFORMATEXTENSIBLE>()).SubFormat;
                    match subtype.to_u128() {
                        0x00000001_0000_0010_8000_00aa00389b71 => 1,
                        0x00000003_0000_0010_8000_00aa00389b71 => 3,
                        _ => 0,
                    }
                }
                tag => tag,
            };
            let initialized = client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_LOOPBACK,
                2_000_000,
                0,
                raw,
                None,
            );
            CoTaskMemFree(Some(raw.cast()));
            initialized?;
            if !matches!(tag, 1 | 3) {
                return Err("Unsupported Windows playback format.".into());
            }
            self.format = Some(super::computer_audio::Downmix::new(
                format.nSamplesPerSec,
                format.nChannels,
                format.wBitsPerSample,
                tag == 3,
                format.nBlockAlign,
            )?);
            self.stream = Some(Stream {
                capture: client.GetService()?,
                client,
                first: true,
            });
        }
        Ok(())
    }

    fn enable(&mut self, enabled: bool) -> Native<()> {
        if enabled {
            let stream = self
                .stream
                .as_ref()
                .ok_or("Computer audio is unavailable.")?;
            unsafe {
                stream.client.Start()?;
            }
        } else {
            self.stream = None;
            self.format = None;
        }
        Ok(())
    }

    fn packet(&mut self) -> Native<Option<Vec<u8>>> {
        let stream = self.stream.as_mut().ok_or("Computer audio is closed.")?;
        let format = self
            .format
            .as_mut()
            .ok_or("Missing computer audio format.")?;
        let failed = |_| "Computer audio was interrupted. Check the Windows default output.";
        unsafe {
            if stream.capture.GetNextPacketSize().map_err(failed)? == 0 {
                return Ok(None);
            }
            let mut ptr = std::ptr::null_mut();
            let (mut n, mut flags) = (0, 0);
            stream
                .capture
                .GetBuffer(&mut ptr, &mut n, &mut flags, None, None)
                .map_err(failed)?;
            let silent = flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0;
            let bytes = if n == 0 || n > 384_000 {
                None
            } else if silent {
                Some(format.convert(&vec![0; n as usize * format.stride]))
            } else if ptr.is_null() {
                None
            } else {
                Some(format.convert(std::slice::from_raw_parts(ptr, n as usize * format.stride)))
            };
            stream.capture.ReleaseBuffer(n).map_err(failed)?;
            match bytes {
                Some(bytes) => Ok(Some(bytes)),
                None => Err("Windows returned an invalid playback packet.".into()),
            }
        }
    }
}

// Windows scopes the MCI alias to its calling thread. Tauri's async commands
// can resume on any thread, so every operation uses this one bounded queue.
fn mci(command: &str) -> Native<String> {
    type Request = (String, mpsc::SyncSender<Native<String>>);
    static PLAYER: OnceLock<Result<mpsc::SyncSender<Request>, String>> = OnceLock::new();
    let commands = PLAYER
        .get_or_init(|| {
            let (tx, rx) = mpsc::sync_channel::<Request>(1);
            std::thread::Builder::new()
                .name("meeting-playback".into())
                .spawn(move || {
                    while let Ok((command, reply)) = rx.recv() {
                        if reply.send(send_mci(&command)).is_err() {
                            // Never leave a delayed play request running after its caller timed out.
                            let _ = send_mci("close vaakmeeting");
                        }
                    }
                })
                .map(|_| tx)
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(|e| e.clone())?;
    let (reply, rx) = mpsc::sync_channel(1);
    commands
        .try_send((command.to_owned(), reply))
        .map_err(|_| "Windows audio player is unavailable.")?;
    rx.recv_timeout(Duration::from_secs(3))
        .map_err(|_| "Windows audio player did not respond.")?
}

fn send_mci(command: &str) -> Native<String> {
    let mut output = [0u16; 64];
    let code =
        unsafe { mciSendStringW(&HSTRING::from(command), Some(&mut output), HWND::default()) };
    // The worker may have closed this alias after an earlier caller timed out.
    if command == "close vaakmeeting" && code == MCIERR_INVALID_DEVICE_NAME {
        return Ok(String::new());
    }
    if code == MCIERR_FILENAME_REQUIRED {
        return Err("Windows could not open this playback path. It may be too long. Use Export WAV to play the recording in another app.".into());
    }
    if code != 0 {
        return Err(format!("Windows WAV playback failed ({code}).").into());
    }
    let n = output.iter().position(|v| *v == 0).unwrap_or(output.len());
    Ok(String::from_utf16_lossy(&output[..n]))
}

pub fn play(path: &Path, from_ms: u64, to_ms: Option<u64>) -> Native<()> {
    let path = path.to_str().ok_or("Invalid WAV path.")?;
    mci(&format!("open \"{path}\" type waveaudio alias vaakmeeting"))?;
    let to = to_ms.map(|end| format!(" to {end}")).unwrap_or_default();
    let result = mci("set vaakmeeting time format milliseconds")
        .and_then(|_| mci(&format!("play vaakmeeting from {from_ms}{to}")));
    if result.is_err() {
        stop()?;
    }
    result.map(|_| ())
}

pub fn position() -> Native<Option<u64>> {
    if mci("status vaakmeeting mode")? != "playing" {
        return Ok(None);
    }
    Ok(Some(
        mci("status vaakmeeting position")?.parse::<u64>()? * 16,
    ))
}

pub fn stop() -> Native<()> {
    mci("close vaakmeeting").map(|_| ())
}
