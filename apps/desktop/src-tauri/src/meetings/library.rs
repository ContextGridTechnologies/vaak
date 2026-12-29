//! A meeting owns one directory. Only finalized WAVs are playable.
use super::{Native, MAX_FRAMES, RATE};
use serde::Serialize;
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::{Instant, UNIX_EPOCH},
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
}

fn header(frames: u64) -> [u8; HEADER as usize] {
    let bytes = (frames * 2) as u32;
    let mut h =
        *b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\0\0\0\0\0\0\0\0\x02\0\x10\0data\0\0\0\0";
    h[4..8].copy_from_slice(&(36 + bytes).to_le_bytes());
    h[24..28].copy_from_slice(&(RATE as u32).to_le_bytes());
    h[28..32].copy_from_slice(&((RATE * 2) as u32).to_le_bytes());
    h[40..44].copy_from_slice(&bytes.to_le_bytes());
    h
}

fn checked(path: &Path) -> io::Result<fs::Metadata> {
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

fn save_title(dir: &Path, title: &str) -> Native<()> {
    valid_title(title)?;
    let temp = dir.join(format!("{}.tmp", Uuid::new_v4()));
    let mut file = File::create_new(&temp)?;
    file.write_all(title.trim().as_bytes())?;
    file.sync_all()?;
    drop(file);
    fs::rename(temp, dir.join("title.txt"))?;
    Ok(())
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
                        dir,
                        frames,
                        synced: Instant::now(),
                    };
                    if partial.finish(true).is_err() {
                        log::warn!("A partial meeting could not be recovered. Will retry on the next list.");
                    }
                }
            }
        }
        if let Ok((_, recording)) = saved(root, &id) {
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
    for entry in fs::read_dir(&dir)? {
        let p = entry?.path();
        if p == wav || p == title || (markers.contains(&p) && checked(&p)?.is_file()) {
            continue;
        }
        // A crash during a title change can leave our own UUID.tmp behind.
        if p.extension().and_then(|s| s.to_str()) == Some("tmp")
            && p.file_stem()
                .and_then(|s| s.to_str())
                .is_some_and(|s| Uuid::parse_str(s).is_ok())
            && checked(&p)?.is_file()
        {
            fs::remove_file(p)?;
        } else {
            return Err("Unexpected files in this meeting folder. The recording was kept.".into());
        }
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
