"""Coordinated self-only Windows experiment. No PID, device or executable options."""
import argparse
import asyncio
import hashlib
import json
import platform
from datetime import datetime, timezone
from pathlib import Path

from evidence import SCORE_PAIRS, OWN, FOREIGN, assess, baseline, summarize
from prompts import simulate

HERE = Path(__file__).resolve().parent
CPP = HERE / "fixtures" / "self_loopback.cpp"
REFERENCE = HERE / "fixtures" / "loopback-results.json"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


async def pair(modes, tag):
    procs = []
    worker = HERE / "target" / tag / "debug/worker.exe"
    try:
        for mode, hz in zip(modes, ["1000", "1740"], strict=True):
            p = await asyncio.create_subprocess_exec(
                str(worker), mode, hz, stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
            procs.append(p)
        ready = await asyncio.wait_for(asyncio.gather(*(p.stdout.readline() for p in procs)), 10)
        for p, line in zip(procs, ready):
            if line.strip() != b"ready":
                error = await asyncio.wait_for(p.stderr.read(), 2)
                raise RuntimeError("setup failed: " + error.decode(errors="replace"))
        for p in procs:
            p.stdin.write(b"g\n")
        data = await asyncio.wait_for(asyncio.gather(*(p.communicate() for p in procs)), 5)
        rows = []
        for p, (out, err) in zip(procs, data):
            if p.returncode:
                raise RuntimeError(f"worker exited {p.returncode}: " + err.decode(errors="replace"))
            rows.append(json.loads(out))
        return assess(modes, rows)
    finally:
        for p in procs:
            if p.returncode is None:
                p.kill()
        await asyncio.wait_for(asyncio.gather(*(p.wait() for p in procs)), 3)


def save(path, body):
    with path.open("x", encoding="utf-8") as f:
        json.dump(body, f, indent=2, allow_nan=False)


async def audio(directory):
    report = dict(windows=platform.version(), arch=platform.machine(), wasapi="0.28.0",
                  sample_rate=48000, pcm16_channels=2, nominal_peak=64,
                  own_min_peak_exclusive=OWN, sibling_limit=FOREIGN,
                  cpp_source_sha256=digest(CPP), reference_sha256=digest(REFERENCE),
                  baseline=baseline(json.loads(REFERENCE.read_text())), pairs=[])
    packets = []
    for idx, modes in enumerate(SCORE_PAIRS, 1):
        try:
            result = await pair(modes, directory.parent.name)
        except (OSError, ValueError, KeyError, TypeError, RuntimeError, TimeoutError) as exc:
            report["error"] = f"pair {idx} {modes} {type(exc).__name__}: {exc}"
            print(report["error"])
            break
        for stream in result["streams"]:
            cpp, rust = stream["cpp"], stream["rust"]
            rust["packet_log_index"] = len(packets)
            packets.append(rust.pop("raw"))
            print(idx, cpp["category"], cpp["hz"], "cpp", cpp["status"], cpp["own_peak"],
                  "rust", rust["status"], [round(p, 4) for p in rust["own_peak"]])
        report["pairs"].append(result)
    report["summary"] = summarize(report["pairs"])
    save(directory / "audio.json", report)
    with (directory / "packets.json").open("x") as f:
        json.dump(packets, f, separators=(",", ":"))
    print(report["summary"])
    if "error" in report or any(s[a]["status"] == "invalid" for p in report["pairs"]
                                for s in p["streams"] for a in ("cpp", "rust")):
        return 1
    return 0 if report["summary"]["synthetic_pass"] else 2


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag", choices=("build", "qa"))
    args = parser.parse_args()
    directory = HERE.parents[1] / "output/meetings" / args.tag / datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    directory.mkdir(parents=True)
    print(directory, flush=True)
    prompts = simulate()
    save(directory / "prompts.json", prompts)
    print({k: v for k, v in prompts.items() if k not in ("trials", "timer_would_start_seconds")})
    status = asyncio.run(audio(directory))
    if not prompts["timer_checks"]:
        return 1
    return status if status or prompts["prompt_gate"] else 2


if __name__ == "__main__":
    raise SystemExit(main())
