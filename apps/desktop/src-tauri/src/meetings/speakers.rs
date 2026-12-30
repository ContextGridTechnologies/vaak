//! Local speaker turns are a separate, resumable view of the original audio.
//! The plain transcript and any pending credit request are never modified.
use super::{guard, library, root, speech_window, Recorder, RATE};
use crate::device::speakers::Engine;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
    time::SystemTime,
};
use tauri::{Manager, WebviewWindow};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Turn {
    start_frame: u64,
    end_frame: u64,
    // Zero denotes overlapping or uncertain voices in the mono source.
    speaker: u32,
    text: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SpeakerTranscript {
    version: u8,
    id: String,
    source_frames: u64,
    modified: SystemTime,
    start_frame: u64,
    end_frame: u64,
    #[serde(default)]
    engine: Engine,
    model: String,
    language: String,
    names: BTreeMap<u32, String>,
    turns: Vec<Turn>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Load,
    Scan { model: String, language: String },
    Next { index: usize },
    Name { speaker: u32, name: String },
}

fn valid_model(model: &str, language: &str) -> bool {
    if let Some(pack) = crate::device::tiny::pack(model) {
        return language == "auto" || pack.languages.contains(&language);
    }
    matches!(
        model,
        "base" | "tiny" | "small-q5_1" | "large-v3-turbo-q5_0"
    ) && matches!(language, "auto" | "en" | "hi")
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.trim() == name
        && name.chars().count() <= 60
        && !name.chars().any(char::is_control)
}

impl SpeakerTranscript {
    fn validate(&self) -> Result<(), String> {
        let mut next = self.start_frame;
        let mut pending = false;
        if self.version != 1
            || next >= self.end_frame
            || self.end_frame > self.source_frames
            || !valid_model(&self.model, &self.language)
            || self.turns.len() > 30_000
            || self.names.len() > self.turns.len()
        {
            return Err("Invalid speaker transcript.".into());
        }
        for t in &self.turns {
            if t.start_frame < next
                || t.end_frame <= t.start_frame
                || t.end_frame > self.end_frame
                || t.end_frame - t.start_frame > 30 * RATE
                || t.speaker > 30_000
                || t.text
                    .as_ref()
                    .is_some_and(|v| pending || v.len() > library::MAX_PART_BYTES)
            {
                return Err("Invalid speaker timing or transcript order.".into());
            }
            pending |= t.text.is_none();
            next = t.end_frame;
        }
        for (&n, v) in &self.names {
            if !valid_name(v) || n == 0 || !self.turns.iter().any(|t| t.speaker == n) {
                return Err("Invalid speaker label.".into());
            }
        }
        Ok(())
    }
    // Matching turn boundaries guarantee the same Whisper input, including
    // padding constrained by adjacent turns. Names belong to the old grouping.
    fn reuse_words(&mut self, old: SpeakerTranscript) {
        if self.model == old.model
            && self.language == old.language
            && self.turns.len() == old.turns.len()
            && self
                .turns
                .iter()
                .zip(&old.turns)
                .all(|(a, b)| a.start_frame == b.start_frame && a.end_frame == b.end_frame)
        {
            for (turn, previous) in self.turns.iter_mut().zip(old.turns) {
                turn.text = previous.text;
            }
        }
    }

    fn rename(&mut self, speaker: u32, name: &str) -> Result<(), String> {
        if speaker == 0 || !self.turns.iter().any(|t| t.speaker == speaker) {
            return Err("Choose a detected speaker.".into());
        }
        let name = name.trim();
        if name.is_empty() {
            self.names.remove(&speaker);
        } else if valid_name(name) {
            self.names.insert(speaker, name.to_owned());
        } else {
            return Err("Enter a speaker name up to 60 characters.".into());
        }
        Ok(())
    }
}

struct Source {
    path: PathBuf,
    json: PathBuf,
    engine: Engine,
    frames: u64,
    modified: SystemTime,
}

impl Source {
    fn open(dir: &Path, id: &str, start: u64, end: u64, engine: Engine) -> Result<Self, String> {
        let (path, row) = library::saved(dir, id).map_err(|e| e.to_string())?;
        if start >= end || end > row.frames {
            return Err("Choose a valid transcript range.".into());
        }
        let modified = library::checked(&path)
            .and_then(|m| m.modified())
            .map_err(|e| e.to_string())?;
        let prefix = match engine {
            Engine::Standard => "speakers",
            Engine::Titanet => "speakers-titanet",
        };
        let json = path.with_file_name(format!("{prefix}-{start}-{end}.json"));
        Ok(Self {
            engine,
            path,
            json,
            frames: row.frames,
            modified,
        })
    }
    fn exists(&self) -> Result<bool, String> {
        match library::checked(&self.json) {
            Ok(meta) if meta.is_file() && meta.len() <= library::MAX_TRANSCRIPT_BYTES => Ok(true),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
            _ => Err("Invalid speaker transcript file.".into()),
        }
    }
    fn load(&self, id: &str, start: u64, end: u64) -> Result<Option<SpeakerTranscript>, String> {
        if !self.exists()? {
            return Ok(None);
        }
        let mut bytes = vec![];
        fs::File::open(&self.json)
            .and_then(|f| {
                f.take(library::MAX_TRANSCRIPT_BYTES + 1)
                    .read_to_end(&mut bytes)
            })
            .map_err(|_| "Cannot open speaker transcript.")?;
        if bytes.len() as u64 > library::MAX_TRANSCRIPT_BYTES {
            return Err("Speaker transcript too large.".into());
        }
        let data: SpeakerTranscript =
            serde_json::from_slice(&bytes).map_err(|_| "Cannot read speaker transcript.")?;
        if data.engine != self.engine
            || data.id != id
            || data.source_frames != self.frames
            || data.modified != self.modified
            || data.start_frame != start
            || data.end_frame != end
        {
            return Err("Speaker transcript does not match this recording.".into());
        }
        data.validate()?;
        Ok(Some(data))
    }
    fn save(&self, dir: &Path, data: &SpeakerTranscript) -> Result<(), String> {
        let now = Self::open(dir, &data.id, data.start_frame, data.end_frame, data.engine)?;
        if now.frames != self.frames || now.modified != self.modified || now.json != self.json {
            return Err("Recording changed during speaker analysis.".into());
        }
        self.exists()?;
        data.validate()?;
        let bytes = serde_json::to_vec(data).map_err(|e| e.to_string())?;
        if bytes.len() as u64 > library::MAX_TRANSCRIPT_BYTES {
            return Err("Speaker transcript too large.".into());
        }
        library::atomic_write(&self.json, &bytes).map_err(|e| e.to_string())
    }
}

fn turns(stdout: &str, start: u64, end: u64) -> Result<Vec<Turn>, String> {
    let bad = "Cannot read speaker timings.";
    let mut lines = stdout.lines().skip_while(|l| l.trim() != "Started");
    lines.next().ok_or(bad)?;
    let mut raw = vec![];
    for line in lines.filter(|s| !s.trim().is_empty()) {
        let fields = line.split_whitespace().collect::<Vec<_>>();
        if fields.len() != 4 || fields[1] != "--" || raw.len() >= 30_000 {
            return Err(bad.into());
        }
        let frame = |s: &str| -> Result<u64, String> {
            let time = s.parse::<f64>().map_err(|_| bad)?;
            if !time.is_finite() || time < 0. || time * RATE as f64 > (end - start + RATE) as f64 {
                return Err(bad.into());
            }
            Ok((start + (time * RATE as f64).round() as u64).min(end))
        };
        let (a, b) = (frame(fields[0])?, frame(fields[2])?);
        let label = fields[3]
            .strip_prefix("speaker_")
            .ok_or(bad)?
            .parse::<u32>()
            .map_err(|_| bad)?;
        if a >= b {
            if a == end {
                continue;
            }
            return Err(bad.into());
        }
        raw.push((a, b, label));
    }
    raw.sort_unstable();
    let mut ids = BTreeMap::new();
    let mut merged: Vec<Turn> = vec![];
    for (a, b, label) in raw {
        let n = ids.len() as u32 + 1;
        let who = *ids.entry(label).or_insert(n);
        if let Some(last) = merged.last_mut() {
            if who == last.speaker && a <= last.end_frame + RATE / 2 {
                last.end_frame = last.end_frame.max(b);
                continue;
            }
            if a < last.end_frame {
                // Avoid duplicate text and do not assign simultaneous speech to one person.
                last.speaker = 0;
                last.end_frame = last.end_frame.max(b);
                continue;
            }
        }
        merged.push(Turn {
            start_frame: a,
            end_frame: b,
            speaker: who,
            text: None,
        });
    }
    let mut out = vec![];
    for mut t in merged {
        while t.end_frame - t.start_frame > 30 * RATE {
            let cut = t.start_frame + 28 * RATE;
            out.push(Turn {
                end_frame: cut,
                ..t.clone()
            });
            t.start_frame = cut;
        }
        out.push(t);
    }
    Ok(out)
}

// A short isolated sound is not enough to name a person. Keep its text and
// playback but leave the speaker uncertain. This is a signal check, not proof
// of identity. Number supported voices in order of first appearance.
fn qualify(path: &Path, turns: &mut [Turn]) -> Result<(), String> {
    use std::io::{Seek, SeekFrom};
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut totals = BTreeMap::<u32, (u64, usize)>::new();
    for t in turns.iter().filter(|t| t.speaker != 0) {
        let entry = totals.entry(t.speaker).or_default();
        entry.0 += t.end_frame - t.start_frame;
        let mut pcm = vec![0; ((t.end_frame - t.start_frame) * 2) as usize];
        file.seek(SeekFrom::Start(44 + t.start_frame * 2))
            .and_then(|_| file.read_exact(&mut pcm))
            .map_err(|_| "Cannot check speech quality.")?;
        entry.1 += pcm
            .chunks_exact(640)
            .filter(|w| {
                let energy = w
                    .chunks_exact(2)
                    .map(|v| i64::from(i16::from_le_bytes([v[0], v[1]])).pow(2))
                    .sum::<i64>();
                energy >= 320 * 130 * 130
            })
            .count();
    }
    let mut labels = BTreeMap::new();
    for t in turns {
        if t.speaker == 0 {
            continue;
        }
        let (duration, clear) = totals[&t.speaker];
        let n = labels.len() as u32 + 1;
        // At least 3 s of evidence including 0.5 s above about -48 dBFS.
        t.speaker = if duration >= RATE * 3 && clear >= 25 {
            *labels.entry(t.speaker).or_insert(n)
        } else {
            0
        };
    }
    Ok(())
}

fn cleaned(text: String) -> String {
    let value = text.trim();
    if !value.chars().any(char::is_alphanumeric)
        || value
            .split_whitespace()
            .all(|w| w.starts_with('[') && w.ends_with(']'))
    {
        return String::new();
    }
    value.to_owned()
}

async fn process(
    dir: &Path,
    models: &Path,
    id: &str,
    start: u64,
    end: u64,
    engine: Option<Engine>,
    request: Request,
) -> Result<Option<SpeakerTranscript>, String> {
    let mut src = Source::open(dir, id, start, end, engine.unwrap_or_default())?;
    let other = || {
        Source::open(
            dir,
            id,
            start,
            end,
            match engine.unwrap_or_default() {
                Engine::Standard => Engine::Titanet,
                Engine::Titanet => Engine::Standard,
            },
        )
    };
    // On first open show the last saved analysis. Writes always address one
    // explicit engine (legacy requests use Standard), never the newest file.
    if engine.is_none() && matches!(request, Request::Load) {
        let alt = other()?;
        let modified = |s: &Source| library::checked(&s.json).and_then(|m| m.modified()).ok();
        if modified(&alt) > modified(&src) {
            src = alt;
        }
    }
    let old = src.load(id, start, end)?;
    let data = match request {
        Request::Load => return Ok(old),
        Request::Scan { model, language } => {
            if old.is_some() {
                return Err("Speaker analysis already exists. Reopen this recording.".into());
            }
            if !valid_model(&model, &language) {
                return Err("Choose a local Whisper model and a supported language.".into());
            }
            let root = dir.to_owned();
            let recording = id.to_owned();
            let full = start == 0 && end == src.frames;
            let path = src.path.clone();
            let result =
                crate::device::speakers::detect(models.to_owned(), src.engine, move |work| {
                    if full {
                        return Ok(path);
                    }
                    let clip = library::export(&root, &recording, work, Some(start), Some(end))
                        .map_err(|e| e.to_string())?;
                    Ok(PathBuf::from(clip.file_name().ok_or("Missing clip name.")?))
                })
                .await?;
            let mut turns = turns(&result, start, end)?;
            let source = src.path.clone();
            let turns = tauri::async_runtime::spawn_blocking(move || {
                qualify(&source, &mut turns)?;
                Ok::<_, String>(turns)
            })
            .await
            .map_err(|_| "Cannot check speech levels.")??;
            let mut data = SpeakerTranscript {
                engine: src.engine,
                version: 1,
                id: id.to_owned(),
                source_frames: src.frames,
                modified: src.modified,
                start_frame: start,
                end_frame: end,
                model,
                language,
                names: BTreeMap::new(),
                turns,
            };
            if let Ok(Some(previous)) = other()?.load(id, start, end) {
                data.reuse_words(previous);
            }
            data
        }
        Request::Name { speaker, name } => {
            let mut data = old.ok_or("Open the speaker transcript first.")?;
            data.rename(speaker, &name)?;
            data
        }
        Request::Next { index } => {
            let mut data = old.ok_or("Find speakers first.")?;
            if data.turns.iter().position(|t| t.text.is_none()) != Some(index) {
                return Err("The speaker transcript changed. Reopen the recording.".into());
            }
            let t = &data.turns[index];
            // Bound context to the selection and never borrow another speaker's turn.
            let left = if index == 0 {
                start
            } else {
                data.turns[index - 1].end_frame
            };
            let right = data.turns.get(index + 1).map_or(end, |t| t.start_frame);
            let audio = speech_window(
                dir,
                id,
                left.max(t.start_frame.saturating_sub(RATE / 6)),
                right.min(t.end_frame + RATE / 6),
            )?;
            let text = crate::device::run_with_language(models, &data.model, audio, &data.language)
                .await
                .map_err(|e| e.message)?;
            data.turns[index].text = Some(cleaned(text));
            data
        }
    };
    src.save(dir, &data)?;
    Ok(Some(data))
}

#[tauri::command]
pub async fn meeting_speakers(
    window: WebviewWindow,
    id: String,
    start_frame: u64,
    end_frame: u64,
    engine: Option<Engine>,
    request: Request,
) -> Result<Option<SpeakerTranscript>, String> {
    guard(&window, "meeting_speakers")?;
    let recorder = window.state::<Recorder>();
    let _job = if matches!(&request, Request::Load) {
        recorder.transcription.lock().await
    } else {
        recorder
            .transcription
            .try_lock()
            .map_err(|_| "Another transcript is in progress. Try again shortly.")?
    };
    let base = window
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?;
    process(
        &root(window.app_handle())?,
        &base.join("SpeechModels"),
        &id,
        start_frame,
        end_frame,
        engine,
        request,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parse_is_clip_relative_and_never_duplicates_overlaps() {
        let rows=turns("config\nStarted\n0.2 -- 1.3 speaker_04\n1.4 -- 2.5 speaker_04\n3 -- 4 speaker_01\n3.9 -- 5 speaker_04\n6 -- 40 speaker_01",2*RATE,42*RATE).unwrap();
        assert_eq!(rows.len(), 4);
        assert_eq!(
            (rows[0].start_frame, rows[0].end_frame, rows[0].speaker),
            (35200, 72000, 1)
        );
        assert_eq!(rows[1].speaker, 0);
        assert_eq!(rows[2].speaker, 2);
        assert_eq!(rows[3].end_frame, 42 * RATE);
        assert!(turns("Started\n", 0, 10 * RATE).unwrap().is_empty());
        for bad in [
            "",
            "Started\nNaN -- 2 speaker_1",
            "Started\n4 -- 3 speaker_1",
            "Started\n0 -- 10000 speaker_1",
            "Started\n0 -- 4 guest",
        ] {
            assert!(turns(bad, 0, 10 * RATE).is_err());
        }
        assert_eq!(cleaned("... ... ...".into()), "");
        assert_eq!(cleaned("[Noise] [Noise]".into()), "");
        assert_eq!(cleaned("हाँ".into()), "हाँ");
    }
    fn fixture() -> (PathBuf, String) {
        (
            std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()),
            uuid::Uuid::new_v4().to_string(),
        )
    }
    #[test]
    fn speaker_labels_survive_reopen_without_mutating_original_or_pending_job() {
        let (dir, id) = fixture();
        let mut track = library::Track::new(&dir, &id, "Synthetic").unwrap();
        track.push(&[0, 16].repeat(4 * RATE as usize)).unwrap();
        track.silence(6 * RATE).unwrap();
        track.finish(false).unwrap();
        let (a, b) = (RATE, 9 * RATE);
        let mut original = library::new_transcript(
            &dir,
            &id,
            a,
            b,
            "vaak".into(),
            Some(uuid::Uuid::new_v4().to_string()),
        )
        .unwrap();
        original.pending = Some(uuid::Uuid::new_v4().to_string());
        library::save_transcript(&dir, &id, &original).unwrap();
        let src = Source::open(&dir, &id, a, b, Engine::Standard).unwrap();
        let mut rows = turns(
            "Started\n0 -- 3 speaker_0\n3 -- 7 speaker_1\n7 -- 8 speaker_0",
            a,
            b,
        )
        .unwrap();
        qualify(&src.path, &mut rows).unwrap();
        assert_eq!(
            rows.iter().map(|t| t.speaker).collect::<Vec<_>>(),
            [1, 0, 1]
        );
        let mut data = SpeakerTranscript {
            engine: Engine::Standard,
            version: 1,
            id: id.clone(),
            start_frame: a,
            end_frame: b,
            modified: src.modified,
            source_frames: src.frames,
            language: "hi".into(),
            model: "base".into(),
            names: BTreeMap::new(),
            turns: rows,
        };
        data.rename(1, "Me").unwrap();
        assert!(data.rename(0, "Guess").is_err());
        assert!(data.rename(2, "Guess").is_err());
        assert!(data.rename(1, "Bad\nname").is_err());
        data.turns[0].text = Some("hello".into());
        src.save(&dir, &data).unwrap();
        assert_eq!(src.load(&id, a, b).unwrap().unwrap().names[&1], "Me");
        assert!(src.load(&id, a, b - 1).is_err());
        let mut legacy = serde_json::to_value(&data).unwrap();
        legacy.as_object_mut().unwrap().remove("engine");
        let legacy: SpeakerTranscript = serde_json::from_value(legacy).unwrap();
        assert_eq!(legacy.engine, Engine::Standard);
        let alt = Source::open(&dir, &id, a, b, Engine::Titanet).unwrap();
        let mut comparison = src.load(&id, a, b).unwrap().unwrap();
        comparison.engine = Engine::Titanet;
        comparison.names.clear();
        comparison.turns[0].speaker = 2;
        comparison.turns[0].text = None;
        comparison.language = "en".into();
        comparison.reuse_words(src.load(&id, a, b).unwrap().unwrap());
        assert!(comparison.turns[0].text.is_none());
        comparison.language = "hi".into();
        comparison.turns[1].end_frame -= 1;
        comparison.reuse_words(src.load(&id, a, b).unwrap().unwrap());
        assert!(comparison.turns[0].text.is_none());
        comparison.turns[1].end_frame += 1;
        comparison.reuse_words(legacy);
        assert_eq!(comparison.turns[0].text.as_deref(), Some("hello"));
        assert!(comparison.names.is_empty());
        assert_eq!(comparison.turns[0].speaker, 2);
        assert!(src.save(&dir, &comparison).is_err());
        fs::File::options()
            .write(true)
            .open(&src.json)
            .unwrap()
            .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(500))
            .unwrap();
        alt.save(&dir, &comparison).unwrap();
        assert_eq!(
            alt.load(&id, a, b).unwrap().unwrap().engine,
            Engine::Titanet
        );
        let newest =
            tauri::async_runtime::block_on(process(&dir, &dir, &id, a, b, None, Request::Load))
                .unwrap()
                .unwrap();
        assert_eq!(newest.engine, Engine::Titanet);
        assert_eq!(src.load(&id, a, b).unwrap().unwrap().names[&1], "Me");
        assert!(serde_json::from_str::<Engine>(r#""../model""#).is_err());
        assert_eq!(
            library::list(&dir, None).unwrap()[0].transcript_ranges,
            vec![[a, b]]
        );
        assert_eq!(
            library::load_transcript(&dir, &id, a, b).unwrap(),
            Some(original)
        );
        data.turns[2].text = Some("Skipped".into());
        assert!(src.save(&dir, &data).is_err());
        data.turns[2].text = None;
        data.turns[1].start_frame = 0;
        assert!(src.save(&dir, &data).is_err());
        library::delete(&dir, &id).unwrap();
        fs::remove_dir(&dir).unwrap();
    }

    // Opt in with a 16 kHz mono PCM16 WAV and a verified local model cache.
    // This exercises the same scan, pause, resume and save path as the player.
    #[test]
    #[ignore = "requires installed Windows CPU models and a controlled speech sample"]
    fn local_speaker_pipeline() {
        let (dir, id) = fixture();
        let models = PathBuf::from(std::env::var_os("VAAK_SPEAKER_MODELS").unwrap());
        let wav = fs::read(std::env::var_os("VAAK_SPEAKER_FIXTURE").unwrap()).unwrap();
        let end = (wav.len() as u64 - 44) / 2;
        assert_eq!(wav[..44], library::header(end));
        let mut track = library::Track::new(&dir, &id, "Offline check").unwrap();
        track.push(&wav[44..]).unwrap();
        track.finish(false).unwrap();
        let start = std::env::var("VAAK_START_FRAME")
            .ok()
            .map_or(0, |s| s.parse().unwrap());
        let lang = std::env::var("VAAK_SPEAKER_LANGUAGE").unwrap_or("en".into());
        let engine = if std::env::var_os("VAAK_TITANET").is_some() {
            Engine::Titanet
        } else {
            Engine::Standard
        };
        let run = |request| {
            tauri::async_runtime::block_on(process(
                &dir,
                &models,
                &id,
                start,
                end,
                Some(engine),
                request,
            ))
            .unwrap()
            .unwrap()
        };
        let mut data = run(Request::Scan {
            model: "base".into(),
            language: lang,
        });
        assert_eq!(data.engine, engine);
        if let Ok(sequence) = std::env::var("VAAK_EXPECT_TURNS") {
            let actual = data
                .turns
                .iter()
                .map(|t| t.speaker.to_string())
                .collect::<Vec<_>>()
                .join(",");
            assert_eq!(actual, sequence);
        }
        let speakers = data.turns.iter().map(|t| t.speaker).max().unwrap_or(0);
        println!("turns={} supported speakers={speakers}", data.turns.len());
        if let Ok(n) = std::env::var("VAAK_EXPECT_SPEAKERS") {
            assert_eq!(speakers, n.parse::<u32>().unwrap());
            if n == "0" {
                assert!(data.turns.is_empty());
            }
        }
        if std::env::var_os("VAAK_SCAN_ONLY").is_none() {
            for index in 0..data.turns.len() {
                let read = run(Request::Load);
                assert!(read.turns[index].text.is_none());
                data = run(Request::Next { index });
                let turn = &data.turns[index];
                println!(
                    "turn {index}: speaker={} chars={}",
                    turn.speaker,
                    turn.text.as_deref().unwrap().chars().count()
                );
            }
            let read = run(Request::Load);
            assert_eq!(read.turns, data.turns);
            if std::env::var_os("VAAK_EXPECT_ABAB").is_some() {
                let text = |id| {
                    data.turns
                        .iter()
                        .filter(|t| t.speaker == id)
                        .map(|t| t.text.as_deref().unwrap())
                        .collect::<Vec<_>>()
                        .join(" ")
                        .to_lowercase()
                };
                let first = text(1);
                let second = text(2);
                assert!(first.matches("wizard").count() >= 2 && !first.contains("tuesday"));
                assert!(
                    second.contains("tuesday")
                        && second.contains("budget")
                        && !second.contains("wizard")
                );
            }
        }
        library::delete(&dir, &id).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
