"""Development-only TitaNet DirectML check. No microphone, meeting data or network."""

import argparse
from collections import Counter
from hashlib import sha256
import json
import os
from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory
from time import perf_counter

import numpy as np
import onnxruntime as ort


def measure(path, providers, features, work):
    options = ort.SessionOptions()
    options.enable_mem_pattern = False
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    options.intra_op_num_threads = 2
    options.enable_profiling = True
    options.profile_file_prefix = str(Path(work) / "ops")
    start = perf_counter()
    session = ort.InferenceSession(str(path), sess_options=options, providers=providers)
    session.disable_fallback()
    init = perf_counter() - start
    outputs, times = [], []
    for values in features:
        inputs = {"audio_signal": values, "length": np.array([values.shape[-1]], dtype=np.int64)}
        start = perf_counter()
        (embedding,) = session.run(["embs"], inputs)
        times.append((perf_counter() - start) * 1000)
        if embedding.shape != (1, 192) or not np.isfinite(embedding).all():
            raise SystemExit("Invalid TitaNet embedding")
        outputs.append(embedding[0])
    events = json.loads(Path(session.end_profiling()).read_text(encoding="utf-8"))
    counts = Counter(e["args"]["provider"] for e in events if e.get("args", {}).get("provider"))
    print(f"Setup {init:.3f} s, first {times[0]:.1f} ms, warm median {median(times[1:]):.1f} ms")
    print("Profiled kernel events", dict(counts))
    return np.array(outputs), counts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", type=int, default=0, help="DXGI adapter index")
    args = parser.parse_args()
    if args.device < 0 or "DmlExecutionProvider" not in ort.get_available_providers():
        raise SystemExit("Choose a nonnegative DirectML adapter and install onnxruntime-directml.")
    model = Path(os.environ["LOCALAPPDATA"]) / "ai.vaak.desktop/SpeechModels/nemo_en_titanet_small.onnx"
    if sha256(model.read_bytes()).hexdigest() != "ad4a1802485d8b34c722d2a9d04249662f2ece5d28a7a039063ca22f515a789e":
        raise SystemExit("Install the verified TitaNet Small model in Vaak first.")
    rng = np.random.default_rng(11)
    features = rng.normal(size=(4, 1, 80, 400)).astype(np.float32)
    print(f"ONNX Runtime {ort.__version__} · synthetic features · CPU")
    with TemporaryDirectory(prefix="vaak-dml-") as work:
        cpu, _ = measure(model, ["CPUExecutionProvider"], features, work)
        print(f"DirectML adapter {args.device}")
        gpu, counts = measure(model, [("DmlExecutionProvider", {"device_id": args.device})], features, work)
    if not counts["DmlExecutionProvider"]:
        raise SystemExit("No DirectML kernels. CPU fallback is not a GPU pass.")
    cosine = (cpu * gpu).sum(axis=1) / (np.linalg.norm(cpu, axis=1) * np.linalg.norm(gpu, axis=1))
    print(f"Minimum cosine similarity {cosine.min():.7f}")
    if not np.all(cosine >= 0.999):
        raise SystemExit("DirectML output differs from CPU.")
    print("TitaNet embedding probe passed. Full diarization and hardware identity require separate checks.")


if __name__ == "__main__":
    main()
