//! A meeting owns one directory. Only finalized WAVs are playable.
use super::{Native, MAX_FRAMES, RATE};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

const HEADER: u64 = 44;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recording {
    pub id: String,
    pub title: String,
    created_at: u64,
    pub frames: u64,
    pub recovered: bool,
    pub quiet_output: bool,
    pub quiet_mic: bool,
    pub quiet_tab: bool,
    pub tab_gap: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub transcript_ranges: Vec<[u64; 2]>,
}

pub(super) fn header(frames: u64) -> [u8; HEADER as usize] {
    let bytes = (frames * 2) as u32;
    let mut h =
        *b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\0\0\0\0\0\0\0\0\x02\0\x10\0data\0\0\0\0";
    h[4..8].copy_from_slice(&(36 + bytes).to_le_bytes());
    h[24..28].copy_from_slice(&(RATE as u32).to_le_bytes());
    h[28..32].copy_from_slice(&((RATE * 2) as u32).to_le_bytes());
    h[40..44].copy_from_slice(&bytes.to_le_bytes());
    h
}

pub(super) fn checked(path: &Path) -> io::Result<fs::Metadata> {
    let meta = path.symlink_metadata()?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err(io::Error::other("Linked meeting files are unsupported."));
        }
    }
    if meta.is_symlink() {
        return Err(io::Error::other("Linked meeting files are unsupported."));
    }
    Ok(meta)
}

fn meeting_path(root: &Path, id: &str) -> Native<PathBuf> {
    if Uuid::parse_str(id)?.to_string() != id || !checked(root)?.is_dir() {
        return Err("Invalid meeting identifier.".into());
    }
    Ok(root.join(id))
}

fn directory(root: &Path, id: &str) -> Native<PathBuf> {
    let dir = meeting_path(root, id)?;
    if !checked(&dir)?.is_dir() {
        return Err("Meeting not found.".into());
    }
    Ok(dir)
}

pub fn valid_title(value: &str) -> Native<()> {
    if value.trim().is_empty() || value.chars().count() > 120 || value.chars().any(char::is_control)
    {
        return Err("Enter a meeting title of 1 to 120 characters.".into());
    }
    Ok(())
}

pub(super) fn atomic_write(path: &Path, bytes: &[u8]) -> Native<()> {
    let temp = path.with_file_name(format!("{}.tmp", Uuid::new_v4()));
    let mut file = File::create_new(&temp)?;
    let result = file.write_all(bytes).and_then(|_| file.sync_all());
    drop(file);
    if let Err(e) = result.and_then(|_| fs::rename(&temp, path)) {
        let _ = fs::remove_file(temp);
        return Err(e.into());
    }
    Ok(())
}

fn save_title(dir: &Path, title: &str) -> Native<()> {
    valid_title(title)?;
    atomic_write(&dir.join("title.txt"), title.trim().as_bytes())
}

// One checkpoint per exact selection. A model/account change must not silently
// reuse an older request ID or turn a partial transcript into another job.
pub(super) const MAX_TRANSCRIPT_BYTES: u64 = 8 * 1024 * 1024;
pub(super) const MAX_PART_BYTES: usize = 64 * 1024;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct TranscriptPart {
    pub start_frame: u64,
    pub end_frame: u64,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Transcript {
    pub start_frame: u64,
    pub end_frame: u64,
    pub model: String,
    pub account_id: Option<String>,
    pub pending: Option<String>,
    #[serde(default)]
    pub expired: bool,
    pub parts: Vec<TranscriptPart>,
    version: u8,
    meeting_id: String,
    source_frames: u64,
    source_modified: SystemTime,
}

pub(super) fn transcript_window(model: &str) -> u64 {
    if model == "vaak" {
        300 * RATE
    } else {
        60 * RATE
    }
}

fn canonical_uuid(value: &str) -> bool {
    Uuid::parse_str(value).is_ok_and(|id| id.to_string() == value)
}

impl Transcript {
    pub(super) fn next_frame(&self) -> u64 {
        self.parts.last().map_or(self.start_frame, |p| p.end_frame)
    }

    fn validate(&self) -> Native<()> {
        let managed = self.model == "vaak";
        if self.version != 1
            || self.model.trim().is_empty()
            || self.model.len() > 256
            || self.model.chars().any(char::is_control)
            || self.account_id.is_some() != managed
            || self
                .account_id
                .as_deref()
                .is_some_and(|id| !canonical_uuid(id))
            || (self.expired
                && (!managed || self.pending.is_some() || self.next_frame() >= self.end_frame))
            || self.pending.as_deref().is_some_and(|id| {
                !managed || !canonical_uuid(id) || self.next_frame() >= self.end_frame
            })
        {
            return Err("Invalid meeting transcript metadata.".into());
        }
        let window = transcript_window(&self.model);
        let mut next = self.start_frame;
        if next >= self.end_frame
            || self.end_frame > self.source_frames
            || self.parts.len() as u64 > (self.end_frame - next).div_ceil(window)
        {
            return Err("Invalid meeting transcript range.".into());
        }
        for part in &self.parts {
            if part.start_frame != next
                || part.end_frame != (next + window).min(self.end_frame)
                || part.text.len() > MAX_PART_BYTES
            {
                return Err("Invalid meeting transcript part.".into());
            }
            next = part.end_frame;
        }
        Ok(())
    }
}

fn transcript_name(start: u64, end: u64) -> String {
    format!("transcript-{start}-{end}.json")
}

fn transcript_range(name: &str) -> Option<[u64; 2]> {
    let prefix = ["speakers-titanet-", "speakers-", "transcript-"]
        .into_iter()
        .find(|prefix| name.starts_with(prefix))?;
    let (start, end) = name
        .strip_prefix(prefix)?
        .strip_suffix(".json")?
        .split_once('-')?;
    let (start, end) = (start.parse::<u64>().ok()?, end.parse::<u64>().ok()?);
    (start < end && end <= MAX_FRAMES && name == format!("{prefix}{start}-{end}.json"))
        .then_some([start, end])
}

pub(super) fn new_transcript(
    root: &Path,
    id: &str,
    start: u64,
    end: u64,
    model: String,
    account_id: Option<String>,
) -> Native<Transcript> {
    let (wav, row) = saved(root, id)?;
    let data = Transcript {
        version: 1,
        meeting_id: row.id,
        source_frames: row.frames,
        source_modified: checked(&wav)?.modified()?,
        start_frame: start,
        end_frame: end,
        model,
        account_id,
        pending: None,
        expired: false,
        parts: vec![],
    };
    data.validate()?;
    Ok(data)
}

fn transcript_path(root: &Path, id: &str, start: u64, end: u64) -> Native<PathBuf> {
    let path = directory(root, id)?.join(transcript_name(start, end));
    match checked(&path) {
        Ok(meta) if meta.is_file() && meta.len() <= MAX_TRANSCRIPT_BYTES => (),
        Ok(_) => return Err("Invalid meeting transcript file.".into()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => (),
        Err(e) => return Err(e.into()),
    }
    Ok(path)
}

pub(super) fn load_transcript(
    root: &Path,
    id: &str,
    start: u64,
    end: u64,
) -> Native<Option<Transcript>> {
    let (wav, row) = saved(root, id)?;
    if start >= end || end > row.frames {
        return Err("Choose a valid transcript range.".into());
    }
    let path = transcript_path(root, id, start, end)?;
    let file = match File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let mut bytes = vec![];
    file.take(MAX_TRANSCRIPT_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_TRANSCRIPT_BYTES {
        return Err("Meeting transcript is too large.".into());
    }
    let data: Transcript = serde_json::from_slice(&bytes)
        .map_err(|_| "Could not read the saved meeting transcript.")?;
    if data.meeting_id != id
        || data.source_frames != row.frames
        || data.source_modified != checked(&wav)?.modified()?
        || data.start_frame != start
        || data.end_frame != end
    {
        return Err("The transcript does not match this recording.".into());
    }
    data.validate()?;
    Ok(Some(data))
}

pub(super) fn save_transcript(root: &Path, id: &str, data: &Transcript) -> Native<()> {
    let (wav, row) = saved(root, id)?;
    if data.meeting_id != id
        || data.source_frames != row.frames
        || data.source_modified != checked(&wav)?.modified()?
    {
        return Err("The recording changed during transcription.".into());
    }
    data.validate()?;
    let path = transcript_path(root, id, data.start_frame, data.end_frame)?;
    let bytes = serde_json::to_vec(data)?;
    if bytes.len() as u64 > MAX_TRANSCRIPT_BYTES {
        return Err("Meeting transcript is too large.".into());
    }
    atomic_write(&path, &bytes)
}

pub struct Track {
    file: File,
    dir: PathBuf,
    pub frames: u64,
    synced: Instant,
}

impl Track {
    pub fn new(root: &Path, id: &str, title: &str) -> Native<Self> {
        fs::create_dir_all(root)?;
        let dir = meeting_path(root, id)?;
        fs::create_dir(&dir)?;
        save_title(&dir, title)?;
        let mut file = File::create_new(dir.join("audio.part"))?;
        file.write_all(&header(0))?;
        file.sync_all()?;
        Ok(Self {
            file,
            dir,
            frames: 0,
            synced: Instant::now(),
        })
    }

    pub fn push(&mut self, pcm: &[u8]) -> Native<()> {
        if pcm.len() % 2 != 0 {
            return Err("Incomplete PCM16 frame.".into());
        }
        let count = (pcm.len() as u64 / 2).min(MAX_FRAMES - self.frames);
        self.file.write_all(&pcm[..2 * count as usize])?;
        self.frames += count;
        if self.synced.elapsed().as_secs() >= 2 {
            self.checkpoint()?;
        }
        Ok(())
    }

    pub fn silence(&mut self, frames: u64) -> Native<()> {
        let mut left = frames.min(MAX_FRAMES - self.frames);
        while left > 0 {
            let n = left.min(1600);
            self.push(&[0; 3200][..2 * n as usize])?;
            left -= n;
        }
        Ok(())
    }

    fn checkpoint(&mut self) -> Native<()> {
        self.file.rewind()?;
        self.file.write_all(&header(self.frames))?;
        self.file.seek(SeekFrom::End(0))?;
        self.file.sync_all()?;
        self.synced = Instant::now();
        Ok(())
    }

    pub(super) fn mark_audio_warnings(&self, status: &super::Status) {
        // A metadata failure must not prevent finalizing the actual recording.
        let remote = status.missing_remote();
        for (quiet, marker) in [
            (status.missing_mic(), "quiet-mic"),
            (remote && status.system_audio, "quiet-output"),
            (remote && !status.system_audio, "quiet-tab"),
            (status.tab_gap_frames > 0, "tab-gap"),
        ] {
            if quiet && File::create_new(self.dir.join(marker)).is_err() {
                log::warn!("Could not retain a missing sound warning.");
            }
        }
    }

    pub fn finish(mut self, recovered: bool) -> Native<()> {
        let partial = self.dir.join("audio.part");
        if self.frames == 0 {
            drop(self.file);
            fs::remove_file(partial)?;
            fs::remove_file(self.dir.join("title.txt"))?;
            fs::remove_dir(self.dir)?;
            return Err("No audio was captured.".into());
        }
        self.file.set_len(HEADER + self.frames * 2)?;
        self.checkpoint()?;
        drop(self.file);
        let name = if recovered {
            "recovered.wav"
        } else {
            "audio.wav"
        };
        fs::rename(partial, self.dir.join(name))?;
        Ok(())
    }
}

fn inspect(path: &Path, partial: bool) -> Native<u64> {
    let meta = checked(path)?;
    if !meta.is_file() || !(HEADER + 2..=HEADER + MAX_FRAMES * 2).contains(&meta.len()) {
        return Err("Invalid meeting file size.".into());
    }
    let frames = (meta.len() - HEADER) / 2;
    let mut bytes = [0; HEADER as usize];
    File::open(path)?.read_exact(&mut bytes)?;
    let expected = header(frames);
    if partial {
        bytes[4..8].copy_from_slice(&expected[4..8]);
        bytes[40..44].copy_from_slice(&expected[40..44]);
    }
    if bytes != expected || (!partial && meta.len() != HEADER + frames * 2) {
        return Err("Invalid meeting WAV.".into());
    }
    Ok(frames)
}

pub fn saved(root: &Path, id: &str) -> Native<(PathBuf, Recording)> {
    let dir = directory(root, id)?;
    let recovered = dir.join("recovered.wav").exists();
    let path = dir.join(if recovered {
        "recovered.wav"
    } else {
        "audio.wav"
    });
    let frames = inspect(&path, false)?;
    let meta = path.metadata()?;
    let created = meta.created().or_else(|_| meta.modified())?;
    let title = dir.join("title.txt");
    let title = match checked(&title) {
        Ok(meta) if meta.is_file() && meta.len() <= 480 => fs::read_to_string(title)?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => if recovered {
            "Recovered meeting"
        } else {
            "Meeting"
        }
        .to_owned(),
        Err(e) => return Err(e.into()),
        _ => return Err("Invalid title.".into()),
    };
    let recording = Recording {
        id: id.into(),
        title,
        created_at: created.duration_since(UNIX_EPOCH)?.as_millis() as u64,
        frames,
        recovered,
        quiet_output: dir.join("quiet-output").is_file(),
        quiet_mic: dir.join("quiet-mic").is_file(),
        quiet_tab: dir.join("quiet-tab").is_file(),
        tab_gap: dir.join("tab-gap").is_file(),
        transcript_ranges: vec![],
    };
    Ok((path, recording))
}

pub fn list(root: &Path, active: Option<&str>) -> Native<Vec<Recording>> {
    if !root.try_exists()? {
        return Ok(vec![]);
    }
    checked(root)?;
    let mut rows = vec![];
    for entry in fs::read_dir(root)? {
        let id = entry?.file_name().to_string_lossy().into_owned();
        if Some(id.as_str()) == active {
            continue;
        }
        let Ok(dir) = directory(root, &id) else {
            continue;
        };
        let part = dir.join("audio.part");
        if part.exists() && !dir.join("audio.wav").exists() && !dir.join("recovered.wav").exists() {
            if let Ok(frames) = inspect(&part, true) {
                if let Ok(file) = OpenOptions::new().write(true).open(part) {
                    // A locked or otherwise unwritable partial must not hide unrelated recordings.
                    let partial = Track {
                        file,
                        dir: dir.clone(),
                        frames,
                        synced: Instant::now(),
                    };
                    if partial.finish(true).is_err() {
                        log::warn!("A partial meeting could not be recovered. Will retry on the next list.");
                    }
                }
            }
        }
        if let Ok((_, mut recording)) = saved(root, &id) {
            // List clip times only. Read the text and verify the recording on open.
            if let Ok(entries) = fs::read_dir(&dir) {
                for file in entries.flatten() {
                    let Some([start, end]) = file.file_name().to_str().and_then(transcript_range)
                    else {
                        continue;
                    };
                    if end <= recording.frames
                        && [start, end] != [0, recording.frames]
                        && checked(&file.path())
                            .is_ok_and(|m| m.is_file() && m.len() <= MAX_TRANSCRIPT_BYTES)
                    {
                        recording.transcript_ranges.push([start, end]);
                    }
                }
                recording.transcript_ranges.sort_unstable();
                recording.transcript_ranges.dedup();
            }
            rows.push(recording);
        }
    }
    rows.sort_unstable_by_key(|r| std::cmp::Reverse(r.created_at));
    Ok(rows)
}

// Bounded waveform preview. Sample up to 100 ms per column, even for a two-hour WAV.
// Silence warnings use all captured samples, never this display approximation.
pub fn waveform(root: &Path, id: &str) -> Native<Vec<u16>> {
    let (path, recording) = saved(root, id)?;
    let mut file = File::open(path)?;
    let count = recording.frames.min(160);
    let mut peaks = Vec::with_capacity(count as usize);
    let mut buffer = [0; 3200];
    for column in 0..count {
        let start = recording.frames * column / count;
        let end = recording.frames * (column + 1) / count;
        let bytes = ((end - start) * 2).min(buffer.len() as u64) as usize;
        file.seek(SeekFrom::Start(HEADER + start * 2))?;
        file.read_exact(&mut buffer[..bytes])?;
        let peak = buffer[..bytes]
            .chunks_exact(2)
            .map(|b| i16::from_le_bytes([b[0], b[1]]).unsigned_abs())
            .max()
            .unwrap_or(0);
        peaks.push(peak);
    }
    Ok(peaks)
}

pub fn rename(root: &Path, id: &str, title: &str) -> Native<Recording> {
    let (_, mut row) = saved(root, id)?;
    save_title(&directory(root, id)?, title)?;
    row.title = title.trim().to_owned();
    Ok(row)
}

pub fn delete(root: &Path, id: &str) -> Native<()> {
    let (wav, _) = saved(root, id)?;
    let dir = directory(root, id)?;
    let title = dir.join("title.txt");
    let markers = [
        dir.join("quiet-output"),
        dir.join("quiet-mic"),
        dir.join("quiet-tab"),
        dir.join("tab-gap"),
    ];
    // Validate every entry before removing even an interrupted UUID.tmp.
    let mut sidecars = Vec::new();
    for entry in fs::read_dir(&dir)? {
        let p = entry?.path();
        if p == wav || p == title || (markers.contains(&p) && checked(&p)?.is_file()) {
            continue;
        }
        let name = p.file_name().and_then(|s| s.to_str()).unwrap_or_default();
        if (transcript_range(name).is_some()
            || name.strip_suffix(".tmp").is_some_and(canonical_uuid))
            && checked(&p)?.is_file()
        {
            sidecars.push(p);
        } else {
            return Err("Unexpected files in this meeting folder. The recording was kept.".into());
        }
    }
    for path in sidecars {
        fs::remove_file(path)?;
    }
    fs::remove_file(wav)?;
    [title]
        .into_iter()
        .chain(markers)
        .try_for_each(|path| match fs::remove_file(path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            result => result,
        })
        .and_then(|_| fs::remove_dir(dir))
        .map_err(|e| {
            format!("Audio deleted. Could not remove the remaining meeting metadata. {e}")
        })?;
    Ok(())
}

pub fn export(
    root: &Path,
    id: &str,
    downloads: &Path,
    start: Option<u64>,
    end: Option<u64>,
) -> Native<PathBuf> {
    let (wav, row) = saved(root, id)?;
    let (start, end) = match (start, end) {
        (None, None) => (0, row.frames),
        (Some(a), Some(b)) if a < b && b <= row.frames => (a, b),
        _ => return Err("Choose a valid start and end within the meeting.".into()),
    };
    let frames = end - start;
    let mut source = File::open(wav)?;
    source.seek(SeekFrom::Start(HEADER + 2 * start))?;
    let mut source = source.take(2 * frames);
    let dest = downloads.join(format!("Vaak Meeting {}.wav", Uuid::new_v4()));
    let mut file = File::create_new(&dest)?;
    let result = file
        .write_all(&header(frames))
        .and_then(|_| io::copy(&mut source, &mut file))
        .and_then(|n| {
            if n != frames * 2 {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            file.sync_all()
        });
    if let Err(err) = result {
        drop(file);
        let _ = fs::remove_file(&dest);
        return Err(err.into());
    }
    Ok(dest)
}

#[cfg(test)]
mod transcript_tests {
    use super::*;

    fn recording(frames: u64) -> (PathBuf, String) {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let id = Uuid::new_v4().to_string();
        let mut track = Track::new(&root, &id, "Demo").unwrap();
        track.silence(frames).unwrap();
        track.finish(false).unwrap();
        (root, id)
    }

    fn part(start_frame: u64, end_frame: u64, text: &str) -> TranscriptPart {
        TranscriptPart {
            start_frame,
            end_frame,
            text: text.into(),
        }
    }

    #[test]
    fn local_checkpoint_tracks_selection_silence_and_final_frame() {
        let (start, split) = (7, 7 + 60 * RATE);
        let end = split + 1;
        let (root, id) = recording(end);
        let mut t = new_transcript(&root, &id, start, end, "base".into(), None).unwrap();
        assert_eq!(t.next_frame(), start);
        t.parts.push(part(start, split, ""));
        save_transcript(&root, &id, &t).unwrap();
        rename(&root, &id, "Changed title").unwrap();
        assert_eq!(load_transcript(&root, &id, start, end).unwrap().unwrap(), t);
        assert!(load_transcript(&root, &id, 0, end).unwrap().is_none());
        t.parts.push(part(t.next_frame(), end, "शुक्रवार"));
        save_transcript(&root, &id, &t).unwrap();
        let saved = load_transcript(&root, &id, start, end).unwrap().unwrap();
        assert_eq!(saved, t);
        assert_eq!(saved.next_frame(), end);
        let json = serde_json::to_value(&saved).unwrap();
        assert_eq!(json["parts"][1]["startFrame"], split);
        delete(&root, &id).unwrap();
        assert!(save_transcript(&root, &id, &t).is_err());
        assert!(!root.join(&id).exists());
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn saved_clip_choices_exclude_full_recording_and_invalid_files() {
        let (root, id) = recording(9);
        for [start, end] in [[0, 9], [5, 9], [0, 7]] {
            let mut t = new_transcript(&root, &id, start, end, "base".into(), None).unwrap();
            t.parts.push(part(start, end, "text"));
            save_transcript(&root, &id, &t).unwrap();
        }
        let invalid = root.join(&id).join("transcript-00-1.json");
        fs::write(&invalid, b"unexpected").unwrap();
        fs::write(root.join(&id).join(transcript_name(1, 10)), b"outside").unwrap();
        assert_eq!(
            list(&root, None).unwrap()[0].transcript_ranges,
            [[0, 7], [5, 9]]
        );
        fs::remove_file(invalid).unwrap();
        delete(&root, &id).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn managed_checkpoint_preserves_request_and_rejects_bad_boundaries() {
        let split = 300 * RATE;
        let end = split + 1;
        let (root, id) = recording(end);
        let account = Some(Uuid::new_v4().to_string());
        assert!(new_transcript(&root, &id, 0, end, "vaak".into(), None).is_err());
        assert!(new_transcript(&root, &id, 0, end, "base".into(), account.clone()).is_err());
        let mut t = new_transcript(&root, &id, 0, end, "vaak".into(), account).unwrap();
        t.pending = Some("bad-id".into());
        assert!(save_transcript(&root, &id, &t).is_err());
        t.pending = Some(Uuid::new_v4().to_string());
        save_transcript(&root, &id, &t).unwrap();
        assert_eq!(load_transcript(&root, &id, 0, end).unwrap().unwrap(), t);
        t.parts.push(part(0, 60 * RATE, "wrong size"));
        assert!(save_transcript(&root, &id, &t).is_err());
        t.parts = vec![part(0, split, "one"), part(split, end, "two")];
        assert!(save_transcript(&root, &id, &t).is_err());
        t.pending = None;
        save_transcript(&root, &id, &t).unwrap();
        t.parts[1].start_frame -= 1;
        assert!(save_transcript(&root, &id, &t).is_err());
        t.parts[1] = part(split, end, &"x".repeat(MAX_PART_BYTES + 1));
        assert!(save_transcript(&root, &id, &t).is_err());
        assert_eq!(
            load_transcript(&root, &id, 0, end).unwrap().unwrap().parts[1].text,
            "two"
        );
        delete(&root, &id).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn transcripts_reject_changed_sources_unexpected_files_and_bad_ranges() {
        let (root, id) = recording(3);
        let dir = root.join(&id);
        assert!(load_transcript(&root, "../escape", 0, 1).is_err());
        assert!(load_transcript(&root, &id, 0, 4).is_err());
        assert!(new_transcript(&root, &id, 1, 1, "base".into(), None).is_err());
        let t = new_transcript(&root, &id, 0, 3, "base".into(), None).unwrap();
        save_transcript(&root, &id, &t).unwrap();
        let path = dir.join(transcript_name(0, 3));
        let wrong = dir.join(transcript_name(0, 2));
        fs::copy(&path, &wrong).unwrap();
        assert!(load_transcript(&root, &id, 0, 2).is_err());
        fs::write(&wrong, b"{invalid").unwrap();
        assert!(load_transcript(&root, &id, 0, 2).is_err());
        File::create(&wrong)
            .unwrap()
            .set_len(MAX_TRANSCRIPT_BYTES + 1)
            .unwrap();
        assert!(load_transcript(&root, &id, 0, 2).is_err());
        let unexpected = dir.join("transcript-00-3.json");
        fs::write(&unexpected, b"keep").unwrap();
        let temp = dir.join(format!("{}.tmp", Uuid::new_v4()));
        fs::write(&temp, b"partial").unwrap();
        assert!(delete(&root, &id).is_err());
        assert!(path.is_file() && temp.is_file() && unexpected.is_file());
        fs::remove_file(unexpected).unwrap();
        let wav = dir.join("audio.wav");
        OpenOptions::new()
            .write(true)
            .open(&wav)
            .unwrap()
            .set_modified(UNIX_EPOCH + std::time::Duration::from_secs(1_600_000_000))
            .unwrap();
        assert!(save_transcript(&root, &id, &t).is_err());
        assert!(load_transcript(&root, &id, 0, 3).is_err());
        delete(&root, &id).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn transcript_path_cannot_be_a_directory_or_link() {
        let (root, id) = recording(1);
        let t = new_transcript(&root, &id, 0, 1, "base".into(), None).unwrap();
        let name = root.join(&id).join(transcript_name(0, 1));
        fs::create_dir(&name).unwrap();
        let reject = || {
            assert!(load_transcript(&root, &id, 0, 1).is_err());
            assert!(save_transcript(&root, &id, &t).is_err());
            assert!(delete(&root, &id).is_err());
        };
        reject();
        fs::remove_dir(&name).unwrap();
        #[cfg(any(unix, windows))]
        {
            let other = root.join("outside");
            fs::write(&other, b"keep").unwrap();
            #[cfg(unix)]
            let linked = std::os::unix::fs::symlink(&other, &name);
            #[cfg(windows)]
            let linked = std::os::windows::fs::symlink_file(&other, &name);
            // Windows may require Developer Mode to create symbolic links.
            if linked.is_ok() {
                reject();
                fs::remove_file(&name).unwrap();
            }
            assert_eq!(fs::read(&other).unwrap(), b"keep");
            fs::remove_file(other).unwrap();
        }
        delete(&root, &id).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
