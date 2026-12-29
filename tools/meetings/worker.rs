//! Synthetic process-tree experiment only, no target/device selector.
use serde_json::{json, Value};
use std::{
    error::Error,
    f64::consts::TAU,
    io::{self, BufRead, BufReader, Write},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use wasapi::{AudioClient, Direction, SampleType, StreamMode, WaveFormat};
use windows::Win32::System::{
    JobObjects::*,
    Performance::{QueryPerformanceCounter, QueryPerformanceFrequency},
    Threading::GetCurrentProcess,
};

type Result<T> = std::result::Result<T, Box<dyn Error>>;
const RATE: usize = 48_000;
const WIDTH: usize = 2_400;

// Keep the non-inheritable job handle open for the worker's process lifetime.
// Windows closes it on exit (even on forced termination) and kills any child.
fn contain_tree() -> Result<()> {
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    // SAFETY: job, current process and the sized, initialized limits are valid here.
    unsafe {
        let job = CreateJobObjectW(None, None)?;
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            std::ptr::from_ref(&limits).cast(),
            std::mem::size_of_val(&limits) as u32,
        )?;
        AssignProcessToJobObject(job, GetCurrentProcess())?;
    }
    Ok(())
}

fn qpc_100ns() -> Result<u64> {
    let (mut ticks, mut frequency) = (0, 0);
    // SAFETY: the two performance APIs write one i64 to the provided locations.
    unsafe {
        QueryPerformanceFrequency(&mut frequency)?;
        QueryPerformanceCounter(&mut ticks)?;
    }
    Ok((ticks as u128 * 10_000_000 / frequency as u128) as u64)
}

// Re-read the retained PCM16 LE bytes after Stop. Use both channels independently.
fn peaks(pcm: &[u8], hz: usize) -> [f64; 2] {
    let kernel: Vec<_> = (0..WIDTH)
        .map(|k| {
            let window = 0.5 - 0.5 * (TAU * k as f64 / WIDTH as f64).cos();
            let (s, c) = (TAU * (k * hz) as f64 / RATE as f64).sin_cos();
            (window * s, window * c)
        })
        .collect();
    [0, 2].map(|offset| {
        let mut peak = 0_f64;
        for window in pcm.windows(WIDTH * 4).step_by(WIDTH / 2 * 4) {
            let (mut a, mut b) = (0.0, 0.0);
            for (frame, (s, c)) in window.chunks_exact(4).zip(&kernel) {
                let v = i16::from_le_bytes([frame[offset], frame[offset + 1]]) as f64;
                a += v * s;
                b += v * c;
            }
            peak = peak.max(4.0 * a.hypot(b) / WIDTH as f64);
        }
        peak
    })
}

fn run(mode: &str, hz: usize) -> Result<()> {
    let mut audio = AudioClient::new_application_loopback_client(std::process::id(), true)?;
    let pcm = WaveFormat::new(16, 16, SampleType::Int, RATE, 2, None).to_waveformatex()?;
    audio.initialize_client(
        &pcm,
        Direction::Capture,
        StreamMode::PollingShared {
            autoconvert: false,
            buffer_duration_hns: 2_000_000,
        },
        None,
    )?;
    let input = audio.get_audiocaptureclient()?;
    let fixture = std::env::current_exe()?.with_file_name("self_loopback.exe");
    let mut child = Command::new(fixture)
        .arg(mode)
        .arg(hz.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut reader = BufReader::new(child.stdout.take().unwrap()).lines();
    if reader.next().transpose()?.as_deref() != Some("ready") {
        return Err("C++ fixture setup failed".into());
    }

    let mut samples = vec![0_u8; 2 * RATE * 4];
    let mut frames = 0;
    let mut raw: Vec<[u64; 4]> = Vec::with_capacity(160);
    println!("ready");
    io::stdout().flush()?;
    let mut go = String::new();
    io::stdin().read_line(&mut go)?;
    if go.trim_end() != "g" {
        return Err("synchronization cancelled".into());
    }

    audio.start_stream()?;
    let start = Instant::now();
    let go_qpc = qpc_100ns()?;
    child.stdin.take().unwrap().write_all(b"g\n")?;
    // End well after the tone (150..750 ms), before child teardown near 1250 ms.
    while start.elapsed() < Duration::from_millis(1200) {
        match input.get_next_packet_size()? {
            Some(0) => thread::sleep(Duration::from_millis(3)),
            Some(n) if frames + n as usize <= samples.len() / 4 => {
                let (count, info) = input.read_from_device(&mut samples[frames * 4..])?;
                if count != n {
                    return Err("short capture packet".into());
                }
                raw.push([
                    info.index,
                    info.timestamp,
                    count.into(),
                    info.flags.to_u32().into(),
                ]);
                frames += count as usize;
            }
            _ => return Err("unexpected packet size or capture capacity exceeded".into()),
        }
    }
    let stop_qpc = qpc_100ns()?;
    audio.stop_stream()?;
    if !child.wait()?.success() {
        return Err("fixture measurement failed".into());
    }
    let cpp: Value = serde_json::from_str(&reader.next().ok_or("no fixture output")??)?;
    samples.truncate(frames * 4);
    let rust = json!({
        "go_qpc_100ns": go_qpc, "stop_qpc_100ns": stop_qpc,
        "captured_frames": frames, "raw": raw,
        "own_peak": peaks(&samples, hz), "sibling_peak": peaks(&samples, 2740 - hz)
    });
    println!("{}", json!({"cpp":cpp, "rust":rust}));
    Ok(())
}

fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().collect();
    if args.len() != 3
        || !matches!(args[1].as_str(), "other" | "comm")
        || !matches!(args[2].as_str(), "1000" | "1740")
    {
        return Err("expected other|comm and 1000|1740 only".into());
    }
    contain_tree()?;
    // wasapi 0.28.0 waits on a condition variable during activation.
    thread::spawn(|| {
        thread::sleep(Duration::from_secs(16));
        std::process::exit(124);
    });
    wasapi::initialize_mta().ok()?;
    let result = run(&args[1], args[2].parse()?);
    // SAFETY: on the initializing thread, after all client objects have dropped.
    unsafe { wasapi::deinitialize() };
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_and_valid_silence_cannot_create_a_marker() {
        assert_eq!(peaks(&[], 1000), [0.0, 0.0]);
        assert_eq!(peaks(&vec![0; RATE * 4], 1740), [0.0, 0.0]);
    }

    #[test]
    fn both_frequencies_are_distinguished_in_each_retained_channel() {
        let signal = |i: usize, hz: usize| {
            (64.0 * (TAU * (i * hz) as f64 / RATE as f64).sin()).round() as i16
        };
        let mut pcm = Vec::new();
        for i in 0..WIDTH * 4 {
            pcm.extend(signal(i, 1000).to_le_bytes());
            pcm.extend(signal(i, 1740).to_le_bytes());
        }
        let [left, right] = peaks(&pcm, 1000);
        assert!((left - 64.0).abs() < 0.3 && right < 0.64);
        let [left, right] = peaks(&pcm, 1740);
        assert!((right - 64.0).abs() < 0.3 && left < 0.64);
    }
}
