//! Offline TinyASR. Select a language once per recording, then run one decoder.
use super::{disk, error, fetch, hex, Asset, Result, SHA256};
use flate2::read::GzDecoder;
use std::{fs, io::Read, path::Path, sync::Mutex};

#[path = "tiny_catalog.rs"]
mod catalog;
pub(crate) use catalog::PACKS;
use catalog::{LID, VAD};

pub(crate) struct Pack {
    pub id: &'static str,
    pub(super) file: Asset,
    pub languages: &'static [&'static str],
}

pub(super) fn url(name: &str) -> String {
    format!(
        "https://huggingface.co/TelegramMessenger/TinyASR/resolve/{}/models/{name}",
        catalog::REV
    )
}

pub(crate) fn pack(id: &str) -> Option<&'static Pack> {
    PACKS.iter().find(|p| p.id == id)
}

pub(crate) fn languages(packs: &[&Pack]) -> Vec<&'static str> {
    let mut codes = Vec::new();
    for code in packs.iter().flat_map(|p| p.languages) {
        if !codes.contains(code) {
            codes.push(*code);
        }
    }
    codes
}

pub(super) fn shared_bytes(dir: &Path) -> u64 {
    [VAD, LID]
        .iter()
        .filter(|a| !a.present(dir))
        .map(|a| a.1)
        .sum()
}

impl Pack {
    pub(super) fn bytes(&self) -> u64 {
        VAD.1 + LID.1 + self.file.1
    }

    pub(super) fn ready(&self, dir: &Path) -> bool {
        self.file.present(dir) && shared_bytes(dir) == 0
    }

    pub(super) async fn download(&self, dir: &Path, progress: impl Fn(u64)) -> Result<()> {
        let mut offset = 0;
        for file in [&VAD, &LID, &self.file] {
            fetch(dir, file, &|n| progress(n + offset)).await?;
            offset += file.1;
        }
        Ok(())
    }
}

pub(super) fn available(dir: &Path, selected: &str, tested: &[String]) -> Vec<&'static Pack> {
    let Some(first) = pack(selected) else {
        return vec![];
    };
    let mut packs = vec![first];
    for id in tested {
        if let Some(other) = pack(id).filter(|p| p.id != selected && p.ready(dir)) {
            packs.push(other);
        }
    }
    packs
}

fn inflate(dir: &Path, file: &Asset) -> Result<Vec<u8>> {
    let invalid =
        || error("Missing or changed TinyASR file. Download this pack again in Settings.");
    if !file.present(dir) {
        return Err(invalid());
    }
    let bytes = fs::read(file.path(dir)).map_err(disk)?;
    if hex(ring::digest::digest(&SHA256, &bytes)) != file.2 {
        return Err(invalid());
    }
    let mut out = Vec::new();
    const LIMIT: u64 = 96 * 1024 * 1024;
    GzDecoder::new(&bytes[..])
        .take(LIMIT + 1)
        .read_to_end(&mut out)
        .map_err(|_| invalid())?;
    if out.len() as u64 > LIMIT {
        return Err(invalid());
    }
    Ok(out)
}

struct Engine {
    lid: tinyasr::lid::Model,
    vad: Vec<u8>,
    decoder: Option<(&'static str, tinyasr::Models)>,
}

// vaak: retain only the most recently used decoder. Switching packs reloads weights.
static ENGINE: Mutex<Option<Engine>> = Mutex::new(None);

impl Engine {
    fn new(dir: &Path) -> Result<Self> {
        let vad = inflate(dir, &VAD)?;
        let mut lid = tinyasr::lid::Model::from_bytes(&inflate(dir, &LID)?).map_err(error)?;
        lid.set_vad(&vad).map_err(error)?;
        lid.set_threads(threads());
        Ok(Self {
            lid,
            vad,
            decoder: None,
        })
    }

    fn decoder(&mut self, dir: &Path, pack: &Pack) -> Result<&tinyasr::Models> {
        if self.decoder.as_ref().is_none_or(|(id, _)| *id != pack.id) {
            let mut model = tinyasr::Models::load(tinyasr::Files {
                asr: &inflate(dir, &pack.file)?,
                vad: &self.vad,
            })
            .map_err(error)?;
            if model.langs() != pack.languages {
                return Err(error("Unexpected TinyASR language list."));
            }
            model.set_threads(threads());
            self.decoder = Some((pack.id, model));
        }
        Ok(&self.decoder.as_ref().unwrap().1)
    }
}

fn threads() -> usize {
    std::thread::available_parallelism().map_or(1, |n| n.get().min(4))
}

fn choose(packs: &[&'static Pack], language: &str) -> Result<&'static Pack> {
    packs
        .iter()
        .copied()
        .find(|p| p.languages.contains(&language))
        .ok_or_else(|| error("Test and use a TinyASR pack for this language first."))
}

pub(super) async fn recognize(
    dir: &Path,
    selected: &'static Pack,
    wav: Vec<u8>,
    language: &str,
    mut packs: Vec<&'static Pack>,
    verify: bool,
) -> Result<(String, String)> {
    let dir = dir.to_owned();
    let language = language.to_owned();
    if packs.is_empty() {
        packs.push(selected);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let audio: Vec<_> = wav[44..]
            .chunks_exact(2)
            .map(|s| i16::from_le_bytes([s[0], s[1]]) as f32 / 32768.)
            .collect();
        let mut cache = ENGINE
            .lock()
            .map_err(|_| error("Restart Vaak to reload TinyASR."))?;
        if verify || cache.is_none() {
            *cache = Some(Engine::new(&dir)?);
        }
        let engine = cache.as_mut().unwrap();
        let code = if language == "auto" {
            let codes = languages(&packs);
            if codes.len() == 1 {
                codes[0].to_string()
            } else {
                engine
                    .lid
                    .detect(&audio, &codes)
                    .map(|(code, _)| code)
                    .ok_or_else(|| {
                        error("Could not identify the language. Choose one in Dictation.")
                    })?
            }
        } else {
            language
        };
        let pack = choose(&packs, &code)?;
        if !pack.ready(&dir) {
            return Err(error("Download this TinyASR pack again in Settings."));
        }
        let mut session =
            tinyasr::Transcription::new(engine.decoder(&dir, pack)?, &code, tinyasr::DEFAULT_BEAM)
                .map_err(error)?;
        session.push(&audio);
        session.finish();
        let mut text = String::new();
        for word in session.flatten() {
            if !word.join && !text.is_empty() {
                text.push(' ');
            }
            text.push_str(&word.text);
        }
        Ok((pack.id.to_owned(), text))
    })
    .await
    .map_err(|_| error("TinyASR could not process this recording."))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routes_only_to_enabled_packs_and_prefers_the_selected_model() {
        assert_eq!(PACKS.len(), 38);
        for p in PACKS {
            assert_eq!(p.file.0, format!("{}.tzf.gz", &p.id[8..]));
            assert_eq!(p.file.2.len(), 64);
            assert!(!p.languages.is_empty());
            assert_eq!(pack(p.id).unwrap().file.2, p.file.2);
        }
        let en = pack("tinyasr-en-es-it-pt").unwrap();
        let hi = pack("tinyasr-hi-mr-ur").unwrap();
        let other = pack("tinyasr-en-ru-uk").unwrap();
        assert!(choose(&[en], "hi").is_err());
        assert_eq!(choose(&[en, hi], "hi-Deva").unwrap().id, hi.id);
        assert_eq!(choose(&[other, en], "en").unwrap().id, other.id);
        assert_eq!(
            languages(&[en, other]),
            ["en", "es", "it", "pt", "ru", "uk"]
        );
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        assert_eq!(available(&dir, hi.id, &[en.id.into()]).len(), 1);
        assert!(available(&dir, "base", &[hi.id.into()]).is_empty());
        assert!(pack("tinyasr-../x").is_none());
    }

    #[test]
    #[ignore = "Requires local TinyASR files and PCM16 test clips in VAAK_TINYASR_QA"]
    fn offline_bilingual_recordings() {
        let dir = std::path::PathBuf::from(std::env::var_os("VAAK_TINYASR_QA").unwrap());
        let en = pack("tinyasr-en-es-it-pt").unwrap();
        let hi = pack("tinyasr-hi-mr-ur").unwrap();
        let packs = available(&dir, en.id, &[hi.id.into()]);
        assert_eq!(packs.len(), 2);
        tauri::async_runtime::block_on(async {
            for (name, language, expected) in [
                ("fixture.wav", "auto", en),
                ("hi.wav", "auto", hi),
                ("hi.wav", "hi-Deva", hi),
            ] {
                let wav = fs::read(dir.join(name)).unwrap();
                let (model, text) = recognize(&dir, en, wav, language, packs.clone(), false)
                    .await
                    .unwrap();
                assert_eq!(model, expected.id);
                if model == en.id {
                    super::super::check_sample(&text).unwrap();
                } else {
                    assert!(text.contains("आपका"));
                }
                if language == "hi-Deva" {
                    assert!(!text.chars().any(|c| c.is_ascii_alphabetic()));
                }
            }
        });
    }
}
