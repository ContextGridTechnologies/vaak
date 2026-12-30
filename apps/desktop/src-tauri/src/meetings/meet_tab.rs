//! A one-use local page for the user's browser tab picker. No meeting URL or title is read.
use super::{Input, Native, Phase, Recorder, RATE};
use std::{
    collections::VecDeque,
    io::{ErrorKind, Read, Write},
    net::{TcpListener, TcpStream},
    thread::sleep,
    time::{Duration, Instant},
};
use tokio_tungstenite::tungstenite::{
    accept_hdr_with_config,
    handshake::server::{Request, Response},
    http::Response as HttpResponse,
    protocol::WebSocketConfig,
    Error, Message, WebSocket,
};
use uuid::Uuid;

const PAGE: &str = include_str!("meet.html");
const BLOCK: usize = RATE as usize / 25;
const TAB_TIMEOUT: Duration = Duration::from_secs(3);
const PACKET: usize = 4 + BLOCK * 2;
const DISCONNECTED: &str =
    "The Meet tab connection closed unexpectedly. Check the saved audio in Meetings.";

pub(super) enum Output {
    Waiting,
    Audio(Vec<u8>, f32),
    Ended,
}

pub(super) struct Tab {
    #[cfg(windows)]
    pub(super) watch: Option<super::call_watch::CallWatch>,
    socket: WebSocket<TcpStream>,
    epoch: u32,
    last_block: Instant,
    mic: VecDeque<i16>,
    timing: TabTiming,
}

// Peek at a bounded request so the WebSocket library can still consume the full upgrade.
fn accept(mut stream: TcpStream, host: &str, key: &str) -> Option<WebSocket<TcpStream>> {
    stream.set_nonblocking(true).ok()?;
    let mut bytes = [0; 8192];
    let deadline = Instant::now() + Duration::from_millis(500);
    let len = loop {
        if Instant::now() >= deadline {
            return None;
        }
        match stream.peek(&mut bytes) {
            Ok(0) => return None,
            Ok(n) => {
                if let Some(i) = bytes[..n].windows(4).position(|w| w == b"\r\n\r\n") {
                    break i + 4;
                }
                if n == bytes.len() {
                    return None;
                }
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => {}
            Err(_) => return None,
        }
        sleep(Duration::from_millis(5));
    };
    let request = std::str::from_utf8(&bytes[..len]).ok()?;
    if request.starts_with("GET / HTTP/1.1\r\n") {
        if !request
            .lines()
            .any(|line| line.eq_ignore_ascii_case(&format!("Host: {host}")))
        {
            return None;
        }
        stream.read_exact(&mut bytes[..len]).ok()?;
        let nonce = Uuid::new_v4().simple().to_string();
        let page = PAGE.replace("__NONCE__", &nonce).replace(
            "__TAB_AUDIO__",
            include_str!("../../../../meetings-extension/tab-audio.js"),
        );
        let headers = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
             Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\n\
             Permissions-Policy: microphone=(), camera=(), display-capture=(self)\r\n\
             Content-Security-Policy: default-src 'none'; base-uri 'none'; frame-ancestors 'none'; \
             script-src 'nonce-{nonce}' blob:; worker-src blob:; connect-src ws://{host}; \
             style-src 'unsafe-inline'; img-src data:\r\nConnection: close\r\n\r\n",
            page.len()
        );
        stream.write_all(headers.as_bytes()).ok()?;
        stream.write_all(page.as_bytes()).ok()?;
        return None;
    }
    let expected = format!("/audio/{key}");
    let origin = format!("http://{host}");
    let config = WebSocketConfig::default()
        .read_buffer_size(4096)
        .max_message_size(Some(PACKET))
        .max_frame_size(Some(PACKET));
    let socket = accept_hdr_with_config(
        stream,
        |request: &Request, response: Response| {
            if request.uri() == expected.as_str()
                && request.headers().get("host").is_some_and(|v| v == host)
                && request
                    .headers()
                    .get("origin")
                    .is_some_and(|v| v == origin.as_str())
            {
                Ok(response)
            } else {
                Err(HttpResponse::builder().status(403).body(None).unwrap())
            }
        },
        Some(config),
    )
    .ok()?;
    socket.get_ref().set_nodelay(true).ok()?;
    Some(socket)
}

fn next_message(socket: &mut WebSocket<TcpStream>) -> Native<Option<Message>> {
    match socket.read() {
        Ok(message) => Ok(Some(message)),
        Err(Error::Io(e)) if e.kind() == ErrorKind::WouldBlock => Ok(None),
        Err(_) => Err(DISCONNECTED.into()),
    }
}

impl Tab {
    pub(super) fn connected(socket: WebSocket<TcpStream>) -> Self {
        Self {
            #[cfg(windows)]
            watch: None,
            socket,
            epoch: 0,
            last_block: Instant::now(),
            mic: VecDeque::new(),
            timing: TabTiming::default(),
        }
    }

    pub fn connect(
        recorder: &Recorder,
        input: &impl Input,
        launch: impl FnOnce(String) -> Native<()>,
    ) -> Native<Option<Self>> {
        input.check()?;
        if !recorder.lock().permit_start()? {
            return Ok(None);
        }
        let listener = TcpListener::bind("127.0.0.1:0")?;
        listener.set_nonblocking(true)?;
        let host = listener.local_addr()?.to_string();
        // The fragment stays out of the initial request. Only one socket can take this reservation.
        let key = Uuid::new_v4().simple().to_string();
        launch(format!("http://{host}/#{key}"))?;
        let mut connection = None;
        let mut last_check = Instant::now();
        let deadline = Instant::now() + Duration::from_secs(120);
        while Instant::now() < deadline {
            if !recorder.lock().permit_start()? {
                return Ok(None);
            }
            if last_check.elapsed() >= Duration::from_millis(250) {
                input.check()?;
                last_check = Instant::now();
            }
            if let Some(socket) = connection.as_mut() {
                match next_message(socket)? {
                    Some(Message::Text(text)) if text == "ready" => {
                        return Ok(Some(Self::connected(connection.take().unwrap())));
                    }
                    Some(Message::Text(text)) if text == "stop" => return Ok(None),
                    Some(Message::Close(_)) => return Ok(None),
                    Some(_) => return Err("Unexpected data before tab audio was ready.".into()),
                    None => {}
                }
            } else {
                match listener.accept() {
                    Ok((stream, peer)) if peer.ip().is_loopback() => {
                        connection = accept(stream, &host, &key);
                    }
                    Ok(_) => {}
                    Err(e) if e.kind() == ErrorKind::WouldBlock => {}
                    Err(e) => return Err(e.into()),
                }
            }
            sleep(Duration::from_millis(15));
        }
        if let Some(socket) = connection.as_mut() {
            let _ = socket.send(Message::text("timeout"));
        }
        Err("Meet connection timed out. No recording was made. Close the old picker and reconnect from Vaak.".into())
    }

    #[cfg(windows)]
    pub(super) fn verify(
        &mut self,
        recorder: &Recorder,
        browser: super::MeetBrowser,
        expected: Option<u64>,
    ) -> Native<bool> {
        if !self.still_sharing()? {
            return Ok(false);
        }
        match super::call_watch::CallWatch::start(recorder, browser, expected) {
            Ok(Some(watch)) => {
                self.watch = Some(watch);
                self.still_sharing()
            }
            Ok(None) => Ok(false),
            Err(err) => {
                self.notice("rejected");
                Err(err)
            }
        }
    }

    // A stop can arrive behind old audio during unmute. The next epoch already
    // discards that audio. Bound the drain to four seconds of 40 ms blocks.
    pub(super) fn still_sharing(&mut self) -> Native<bool> {
        for _ in 0..100 {
            match next_message(&mut self.socket)? {
                None => return Ok(true),
                Some(Message::Text(text)) if text == "stop" => return Ok(false),
                Some(Message::Close(_)) => return Ok(false),
                Some(Message::Binary(data)) if self.epoch > 0 && data.len() == PACKET => {}
                _ => return Err("Unexpected tab audio before capture.".into()),
            }
        }
        Err("Tab audio fell behind. Recording stopped.".into())
    }

    #[cfg(any(windows, test))]
    pub(super) fn notice(&mut self, message: &'static str) {
        if self.socket.send(Message::text(message)).is_err() || self.epoch == 0 {
            return;
        }
        // At a desktop stop the browser is still sending audio. Dropping the
        // socket with unread packets can reset TCP and lose the save notice.
        // Discard the tail until the browser closes, without waiting on a hung tab.
        let deadline = Instant::now() + Duration::from_millis(500);
        while Instant::now() < deadline {
            match next_message(&mut self.socket) {
                Ok(None) => sleep(Duration::from_millis(2)),
                Ok(Some(Message::Close(_))) | Err(_) => break,
                Ok(Some(_)) => {}
            }
        }
    }

    pub fn set_phase(&mut self, phase: Phase) -> Native<()> {
        self.epoch += 1;
        self.mic.clear();
        self.timing.high_since = None;
        self.last_block = Instant::now();
        let mode = match phase {
            Phase::Paused => "paused",
            Phase::Muted => "muted",
            _ => "recording",
        };
        self.socket
            .send(Message::text(format!("{} {mode}", self.epoch)))
            .map_err(|_| DISCONNECTED)?;
        Ok(())
    }

    /// Return true once a whole tab packet can be mixed without padding the mic.
    pub fn push_mic(&mut self, pcm: &[u8]) -> Native<bool> {
        queue_mic(&mut self.mic, pcm)
    }

    pub(super) fn tab_gap_frames(&self) -> u64 {
        self.timing.unpaired_frames
    }

    pub fn poll(&mut self, phase: Phase) -> Native<Output> {
        if phase != Phase::Paused && self.last_block.elapsed() > TAB_TIMEOUT {
            return Err("Tab audio stopped arriving. Check the shared tab and try again.".into());
        }
        match next_message(&mut self.socket)? {
            Some(Message::Binary(data)) if data.len() == PACKET => {
                // Never write packets queued before Pause, Resume or a change of mic state.
                if phase == Phase::Paused || data[..4] != self.epoch.to_le_bytes() {
                    return Ok(Output::Waiting);
                }
                let now = Instant::now();
                let spacing = now.duration_since(self.last_block);
                self.last_block = now;
                Ok(self.timing.mix(&data[4..], &mut self.mic, now, spacing))
            }
            Some(Message::Text(text)) if text == "stop" => Ok(Output::Ended),
            Some(Message::Text(text)) if text == "lost" => {
                Err("Recording interrupted. The call or its audio changed.".into())
            }
            Some(Message::Close(_)) => Err(DISCONNECTED.into()),
            None => Ok(Output::Waiting),
            _ => Err("Invalid audio from the shared tab. Recording stopped.".into()),
        }
    }
}

// A temporary delivery burst can drain without a gap. A sustained shortage of
// tab frames must not consume the mic queue until the whole recording aborts.
#[derive(Default)]
struct TabTiming {
    high_since: Option<Instant>,
    unpaired_frames: u64,
}

impl TabTiming {
    fn mix(
        &mut self,
        tab: &[u8],
        mic: &mut VecDeque<i16>,
        now: Instant,
        spacing: Duration,
    ) -> Output {
        let mut output = mix(tab, mic);
        if mic.len() < 6 * BLOCK {
            self.high_since = None;
            return output;
        }
        let since = *self.high_since.get_or_insert(now);
        // A valid packet from this epoch is required on every pass. Never
        // extend a timeout or replay a packet to cover missing speech.
        if now.saturating_duration_since(since) >= Duration::from_millis(500)
            && spacing >= Duration::from_millis(20)
        {
            if let Output::Audio(bytes, _) = &mut output {
                // Preserve one additional mic block at the normal mix gain.
                // Surface this interval both live and on the saved recording.
                bytes.extend(mic.drain(..BLOCK).flat_map(|s| (s / 2).to_le_bytes()));
                self.unpaired_frames += BLOCK as u64;
            }
        }
        output
    }
}

// Mic packets can keep arriving when the browser briefly stops delivering.
// Bound them by the same deadline as the tab. No synthetic tab packets are written.
fn queue_mic(mic: &mut VecDeque<i16>, pcm: &[u8]) -> Native<bool> {
    if mic.len() + pcm.len() / 2 > (RATE * TAB_TIMEOUT.as_secs()) as usize {
        return Err("Tab audio fell behind the microphone. Recording stopped.".into());
    }
    mic.extend(
        pcm.chunks_exact(2)
            .map(|s| i16::from_le_bytes([s[0], s[1]])),
    );
    Ok(mic.len() >= BLOCK)
}

// The tab supplies the timeline, including silent intervals. Leave headroom for simultaneous speech.
fn mix(tab: &[u8], mic: &mut VecDeque<i16>) -> Output {
    let mut pcm = Vec::with_capacity(tab.len());
    // Correct clock drift gradually. At higher load trim one quiet sample
    // in each half of the block, never a whole packet of microphone speech.
    let trims = if mic.len() > 6 * BLOCK {
        2
    } else if mic.len() > 3 * BLOCK {
        1
    } else {
        0
    };
    for part in (0..trims).rev() {
        let start = part * BLOCK / trims;
        if let Some((at, _)) = mic
            .iter()
            .skip(start)
            .take(BLOCK / trims)
            .enumerate()
            .min_by_key(|(_, s)| s.unsigned_abs())
        {
            mic.remove(start + at);
        }
    }
    let mut peak = 0;
    for bytes in tab.chunks_exact(2) {
        let remote = i16::from_le_bytes([bytes[0], bytes[1]]);
        peak = peak.max(remote.unsigned_abs());
        let local = mic.pop_front().unwrap_or(0);
        let sample = ((local as i32 + remote as i32) / 2) as i16;
        pcm.extend_from_slice(&sample.to_le_bytes());
    }
    Output::Audio(pcm, peak as f32 / 32768.)
}

impl Drop for Tab {
    fn drop(&mut self) {
        let _ = self.socket.close(None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_tungstenite::tungstenite::{client::IntoClientRequest, connect};

    #[test]
    fn a_tab_delivery_gap_can_recover_inside_the_existing_watchdog() {
        let mut queue = VecDeque::new();
        let mic: Vec<_> = (0..BLOCK * 33)
            .flat_map(|i| (1000 + (i / BLOCK) as i16).to_le_bytes())
            .collect();
        // Only the browser stalls. The microphone keeps delivering 10 ms packets.
        for packet in mic.chunks(320) {
            queue_mic(&mut queue, packet).unwrap();
        }
        assert_eq!(queue.len(), BLOCK * 33);
        for i in 0..33 {
            let packet = 3000i16.to_le_bytes().repeat(BLOCK);
            let Output::Audio(bytes, level) = mix(&packet, &mut queue) else {
                panic!("expected both sources")
            };
            assert!(level > 0.09);
            let expected = 2000 + i / 2;
            let middle = i16::from_le_bytes([bytes[BLOCK], bytes[BLOCK + 1]]);
            assert_eq!(middle, expected);
        }
        assert!(queue.is_empty());
    }

    #[test]
    fn a_missing_tab_cannot_grow_the_mic_queue_beyond_three_seconds() {
        let mut queue = VecDeque::new();
        let pcm = vec![0; 2 * 3 * RATE as usize];
        assert!(queue_mic(&mut queue, &pcm).unwrap());
        assert!(queue_mic(&mut queue, &[0, 0]).is_err());
        assert_eq!(queue.len(), 3 * RATE as usize);
    }

    #[test]
    fn sustained_clock_skew_does_not_consume_the_delivery_gap_budget() {
        let mut queue = VecDeque::new();
        let silence = [0; 2 * BLOCK];
        // Two excess samples per block is just over 0.3% clock skew.
        for _ in 0..6000 {
            queue.extend([2000; BLOCK + 2]);
            mix(&silence, &mut queue);
        }
        assert!(
            queue.len() <= 6 * BLOCK,
            "residual samples: {}",
            queue.len()
        );
        for _ in 0..3000 {
            queue.extend([2000; BLOCK]);
            mix(&silence, &mut queue);
        }
        assert!(queue.len() <= 2 * BLOCK);
    }

    #[test]
    fn slow_but_live_tab_preserves_mic_words_and_marks_unpaired_time() {
        // A live tab produces 40 ms every 64 ms for 8 s. Neither source stops.
        let mut timing = TabTiming::default();
        let mut mic = VecDeque::new();
        let mut now = Instant::now();
        let mut mixed = 0;
        let mut remote = 0;
        for _ in 0..125 {
            let delta = Duration::from_millis(64);
            now += delta;
            queue_mic(&mut mic, &2000i16.to_le_bytes().repeat(1024)).unwrap();
            let Output::Audio(bytes, _) =
                timing.mix(&4000i16.to_le_bytes().repeat(BLOCK), &mut mic, now, delta)
            else {
                panic!("missing packet")
            };
            for frame in bytes.chunks_exact(2) {
                let sample = i16::from_le_bytes([frame[0], frame[1]]);
                assert!(matches!(sample, 1000 | 3000), "unexpected or empty audio");
                mixed += 1;
                remote += usize::from(sample == 3000);
            }
        }
        assert_eq!(remote, 125 * BLOCK);
        assert!(timing.unpaired_frames > 0);
        assert_eq!(mixed, remote + timing.unpaired_frames as usize);
        assert!(mic.len() < RATE as usize / 2);
    }

    #[test]
    fn brief_bursts_and_mic_mute_never_invent_gap_audio() {
        let mut timing = TabTiming::default();
        let mut mic = VecDeque::from(vec![1000; BLOCK * 33]);
        let mut now = Instant::now();
        for i in 0..33 {
            let step = Duration::from_millis(if i == 0 { 1320 } else { 1 });
            now += step;
            let Output::Audio(bytes, _) = timing.mix(&[0; BLOCK * 2], &mut mic, now, step) else {
                panic!("missing packet")
            };
            assert_eq!(bytes.len(), BLOCK * 2);
        }
        assert!(mic.is_empty());
        let Output::Audio(bytes, _) = timing.mix(
            &[0; BLOCK * 2],
            &mut mic,
            now + Duration::from_secs(1),
            Duration::from_secs(1),
        ) else {
            panic!("missing muted packet")
        };
        assert_eq!(bytes, vec![0; BLOCK * 2]);
        assert_eq!(timing.unpaired_frames, 0);
    }

    #[test]
    fn faster_mic_clock_does_not_accumulate_unbounded_delay() {
        let mut queue = VecDeque::new();
        let silence = [0; BLOCK * 2];
        for i in 0..4000 {
            queue.extend([1; BLOCK]);
            if i % 2 == 0 {
                queue.push_back(2);
            }
            mix(&silence, &mut queue);
        }
        assert!(queue.len() <= 2 * BLOCK);
    }

    #[test]
    fn mixed_samples_are_bounded_and_remote_level_is_independent_of_mic() {
        let mut mic = VecDeque::from([i16::MAX, i16::MIN, 2000]);
        let remote = [i16::MAX, i16::MIN, 0, 1000].map(i16::to_le_bytes).concat();
        let Output::Audio(bytes, level) = mix(&remote, &mut mic) else {
            panic!()
        };
        assert_eq!(level, 1.);
        assert_eq!(
            bytes,
            [i16::MAX, i16::MIN, 1000, 500]
                .map(i16::to_le_bytes)
                .concat()
        );
        mic.push_back(10000);
        assert!(matches!(mix(&[0, 0], &mut mic), Output::Audio(_, 0.)));
    }

    #[test]
    fn rejects_untrusted_clients_and_drops_stale_audio_after_pause() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let host = listener.local_addr().unwrap().to_string();
        std::thread::scope(|scope| {
            let address = host.clone();
            let sender = scope.spawn(move || {
                let open = |key: &str, origin: &str| {
                    let mut req = format!("ws://{address}/audio/{key}")
                        .into_client_request()
                        .unwrap();
                    req.headers_mut().insert("origin", origin.parse().unwrap());
                    connect(req)
                };
                let origin = format!("http://{address}");
                assert!(open("correct", "https://example.org").is_err());
                assert!(open("stale", &origin).is_err());
                let mut ws = open("correct", &origin).unwrap().0;
                for mode in ["1 recording", "2 paused", "3 muted"] {
                    assert_eq!(ws.read().unwrap(), Message::text(mode));
                }
                for epoch in [1u32, 2, 3] {
                    let mut b = [0; PACKET];
                    b[..4].copy_from_slice(&epoch.to_le_bytes());
                    b[4..6].copy_from_slice(&(epoch as i16 * 1000).to_le_bytes());
                    ws.send(Message::binary(b.to_vec())).unwrap();
                }
                ws.send(Message::binary(vec![0; 16])).unwrap();
                ws.send(Message::binary(vec![0; PACKET])).unwrap();
                ws.send(Message::text("stop")).unwrap();
            });
            for _ in 0..2 {
                assert!(accept(listener.accept().unwrap().0, &host, "correct").is_none());
            }
            let socket = accept(listener.accept().unwrap().0, &host, "correct").unwrap();
            let mut tab = Tab {
                #[cfg(windows)]
                watch: None,
                socket,
                epoch: 0,
                last_block: Instant::now(),
                mic: VecDeque::new(),
                timing: TabTiming::default(),
            };
            tab.set_phase(Phase::Recording).unwrap();
            tab.push_mic(&2000i16.to_le_bytes()).unwrap();
            tab.set_phase(Phase::Paused).unwrap();
            tab.set_phase(Phase::Muted).unwrap();
            sender.join().unwrap();
            for _ in 0..2 {
                assert!(matches!(tab.poll(Phase::Muted).unwrap(), Output::Waiting));
            }
            let Output::Audio(bytes, _) = tab.poll(Phase::Muted).unwrap() else {
                panic!()
            };
            assert_eq!(bytes[..2], 1500i16.to_le_bytes());
            assert!(tab.poll(Phase::Muted).is_err());
            assert!(
                !tab.still_sharing().unwrap(),
                "queued stop must block unmute"
            );
        });
    }
}
