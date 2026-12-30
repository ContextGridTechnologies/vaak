//! Windows CPU helper for local meeting diarization. Paths, versions and
//! archive members are fixed here. Only verified assets are ever executed.
use super::{disk, error, Asset, Result, Worker, DIRECT, INFERENCE};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::process::Command;

#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    #[default]
    Standard,
    Titanet,
}

impl Engine {
    pub(super) fn from_download(id: &str) -> Option<Self> {
        match id {
            "meeting-speakers" => Some(Self::Standard),
            "meeting-speakers-titanet" => Some(Self::Titanet),
            _ => None,
        }
    }

    fn embedding(self) -> &'static Asset {
        match self {
            Self::Standard => &ASSETS[2],
            Self::Titanet => &ASSETS[3],
        }
    }

    fn assets(self) -> [&'static Asset; 3] {
        [&ASSETS[0], &ASSETS[1], self.embedding()]
    }

    // The same distance does not mean the same thing in both embedding spaces.
    fn threshold(self) -> &'static str {
        match self {
            Self::Standard => "0.92",
            Self::Titanet => "0.84",
        }
    }

    pub(super) fn remaining(self, dir: &Path) -> u64 {
        self.assets()
            .iter()
            .filter(|a| !a.present(dir))
            .map(|a| a.1)
            .sum()
    }
}

const BIN: &str = "sherpa-onnx-v1.13.8-win-x64-shared-MD-MinSizeRel-no-tts";
const SEG: &str = "sherpa-onnx-pyannote-segmentation-3-0";
const EXE: &str = "sherpa-onnx-offline-speaker-diarization.exe";
const ASSETS: [Asset; 4] = [
    Asset(
        "sherpa-onnx-v1.13.8-win-x64-shared-MD-MinSizeRel-no-tts.tar.bz2",
        16168344,
        "8d1a53966701b24d7353b234f0b02a07992c3433612ab42fcbaa50e4ac7edce4",
    ),
    Asset(
        "sherpa-onnx-pyannote-segmentation-3-0.tar.bz2",
        6958444,
        "24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488",
    ),
    Asset(
        "3dspeaker_speech_eres2net_sv_en_voxceleb_16k.onnx",
        26485264,
        "c4947caf150b8502fdd75bbe4089b971ab1ec42e90ee3ba547faca2cde44d9ee",
    ),
    Asset(
        "nemo_en_titanet_small.onnx",
        40257283,
        "ad4a1802485d8b34c722d2a9d04249662f2ece5d28a7a039063ca22f515a789e",
    ),
];

pub(super) fn release(name: &str) -> Option<&'static str> {
    let i = ASSETS.iter().position(|a| a.0 == name)?;
    // The upstream release tag spells "recongition" this way.
    Some(
        [
            "v1.13.8",
            "speaker-segmentation-models",
            "speaker-recongition-models",
            "speaker-recongition-models",
        ][i],
    )
}

pub(super) async fn download(dir: &Path, engine: Engine, progress: impl Fn(u64)) -> Result<()> {
    fs::create_dir_all(dir).map_err(disk)?;
    let total = engine.assets().iter().map(|a| a.1).sum::<u64>();
    let mut done = 0;
    for asset in engine.assets() {
        super::fetch(dir, asset, &|n| progress((done + n) * 100 / total)).await?;
        done += asset.1;
    }
    Ok(())
}

async fn unpack(dir: &Path, work: &Path, i: usize, prefix: &str, files: &[&str]) -> Result<()> {
    let system = std::env::var_os("SystemRoot")
        .ok_or_else(|| error("Windows system directory unavailable."))?;
    let mut cmd = Command::new(PathBuf::from(system).join("System32").join("tar.exe"));
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let task = cmd
        .current_dir(work)
        .kill_on_drop(true)
        .arg("-xf")
        .arg(ASSETS[i].path(dir))
        .arg("--strip-components")
        .arg((prefix.matches('/').count() + 1).to_string())
        .args(files.iter().map(|f| format!("{prefix}/{f}")))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    if !matches!(tokio::time::timeout(Duration::from_secs(90),task).await,Ok(Ok(code)) if code.success())
    {
        return Err(error(
            "Cannot unpack speaker models. Check Windows tar and free space.",
        ));
    }
    Ok(())
}

// The scratch directory exists only for the lifetime of the child. The
// recording layer supplies a validated WAV or exports only the chosen clip.
pub(crate) async fn detect(
    dir: PathBuf,
    engine: Engine,
    prepare: impl FnOnce(&Path) -> std::result::Result<PathBuf, String> + Send + 'static,
) -> std::result::Result<String, String> {
    if !DIRECT {
        return Err("Speaker detection requires Windows x64.".into());
    }
    let _job = INFERENCE.lock().await;
    let (dir, work) = tauri::async_runtime::spawn_blocking(move || {
        if !engine.assets().iter().all(|a| a.verified(&dir)) {
            return Err(
                "Speaker files are missing or changed. Download the speaker models again."
                    .to_string(),
            );
        }
        let path = dir.join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&path)
            .map_err(|_| "Cannot create a private speaker workspace.".to_string())?;
        Ok((dir, Worker(path)))
    })
    .await
    .map_err(|_| "Speaker preparation failed.")??;
    unpack(
        &dir,
        &work.0,
        0,
        &format!("{BIN}/bin"),
        &[EXE, "onnxruntime.dll", "onnxruntime_providers_shared.dll"],
    )
    .await
    .map_err(|e| e.message)?;
    unpack(&dir, &work.0, 1, SEG, &["model.onnx"])
        .await
        .map_err(|e| e.message)?;
    let scratch = work.0.clone();
    let audio = tauri::async_runtime::spawn_blocking(move || prepare(&scratch))
        .await
        .map_err(|_| "Cannot read the selected audio.")??;
    let mut cmd = Command::new(work.0.join(EXE));
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let task = cmd
        .current_dir(&work.0)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .args([
            "--print-args=false",
            "--segmentation.pyannote-model=model.onnx",
            "--segmentation.pyannote-window-shift-ratio=0.25",
            "--segmentation.num-threads=2",
            "--embedding.num-threads=2",
        ])
        .arg(format!(
            "--clustering.cluster-threshold={}",
            engine.threshold()
        ))
        .arg(format!("--embedding.model=../{}", engine.embedding().0))
        .arg(audio)
        .output();
    let out = tokio::time::timeout(Duration::from_secs(5400), task)
        .await
        .map_err(|_| "Speaker analysis took too long. Try a shorter section.")?
        .map_err(|_| "Cannot start the speaker detector on this computer.")?;
    if !out.status.success() {
        return Err("Speaker analysis failed. Try another section of this recording.".into());
    }
    // Never log child output, paths, speech, or speaker assignments.
    String::from_utf8(out.stdout).map_err(|_| "Unrecognized speaker output.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn download_only_shares_verified_runtime_and_segmentation() {
        let work = Worker(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        fs::create_dir(&work.0).unwrap();
        assert_eq!(Engine::Standard.remaining(&work.0), 49_612_052);
        assert_eq!(Engine::Titanet.remaining(&work.0), 63_384_071);
        assert_eq!(
            Engine::from_download("meeting-speakers-titanet"),
            Some(Engine::Titanet)
        );
        assert_eq!(Engine::from_download("../titanet"), None);
        assert_eq!(
            release(Engine::Titanet.embedding().0),
            Some("speaker-recongition-models")
        );
        for asset in Engine::Standard.assets() {
            fs::File::create(asset.path(&work.0))
                .unwrap()
                .set_len(asset.1)
                .unwrap();
        }
        assert_eq!(Engine::Standard.remaining(&work.0), 0);
        assert_eq!(Engine::Titanet.remaining(&work.0), 40_257_283);
        let asset = Engine::Titanet.embedding();
        fs::File::create(asset.path(&work.0))
            .unwrap()
            .set_len(asset.1)
            .unwrap();
        assert!(!asset.verified(&work.0));
    }
}
