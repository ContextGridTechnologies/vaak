"""Offline QA recount from raw fields only. Supply one complete result directory."""
from collections import Counter
from hashlib import sha256
import json
from math import isfinite
from pathlib import Path
import sys

if not __debug__:
    raise RuntimeError("Run with assertions enabled")
d = Path(sys.argv[1])
audit = Path(__file__).resolve().parent / "fixtures"
a, logs, prompts = [json.loads((d / name).read_bytes()) for name in ("audio.json", "packets.json", "prompts.json")]
assert not a.get("error") and len(a["pairs"]) == 5 and len(logs) == 10
assert (a["sample_rate"], a["pcm16_channels"], a["nominal_peak"]) == (48000, 2, 64)
reference = (audit / "loopback-results.json").read_bytes()
assert sha256(reference).hexdigest() == a["reference_sha256"]
assert sha256((audit / "self_loopback.cpp").read_bytes()).hexdigest() == a["cpp_source_sha256"]
print(d.name, a["windows"], "baseline", Counter((s["category"], s["own_peak"] > 6.4)
      for p in json.loads(reference)["pairs"] for s in p["streams"]))
counts, foreign, total, unknown = Counter(), [], [0, 0], 0
for i, (pair, expected) in enumerate(zip(a["pairs"], ["oo", "co", "oc", "cc", "oo"], strict=True)):
    cpp, rs = zip(*((s["cpp"], s["rust"]) for s in pair["streams"]))
    assert len(cpp) == 2 and [c["category"] for c in cpp] == [{"o":"other","c":"comm"}[m] for m in expected]
    assert [c["hz"] for c in cpp] == [1000, 1740]
    skew = abs(cpp[0]["render_start_ms"] - cpp[1]["render_start_ms"])
    go_skew = abs(rs[0]["go_qpc_100ns"] - rs[1]["go_qpc_100ns"]) / 10000
    raw = logs[2*i:2*i+2]
    overlap = (min(p[-1][1] for p in raw) - max(p[0][1] for p in raw))/10000
    assert skew < 100 and go_skew < 100 and overlap > 1000
    print(f"{i+1} {expected} render skew {skew} ms, go skew {go_skew} ms, packet overlap {overlap} ms")
    for j, (c, r, packets) in enumerate(zip(cpp, rs, raw, strict=True)):
        assert c["render_start_ms"] > 0 and 0 < c["render_session_peak"] <= 1
        assert (c["rendered_frames"], c["final_padding"]) == (28800, 0)
        assert all(c[k] == 0 for k in ("discontinuity_flags", "bad_timestamps", "silent_flags"))
        assert 1100 <= c["qpc_span_ms"] <= 1400 and c["captured_frames"] == c["packets"]*480
        extra = c["qpc_span_ms"] - (c["packets"]-1)*10
        if abs(extra) > 1:
            print(f'  INVALID C++ {c["hz"]} Hz total span vs nominal {extra:+.3f} ms, packet timing unavailable')
        assert r["packet_log_index"] == 2*i+j
        assert all(len(p)==4 and all(type(x) is int and x>=0 for x in p) for p in packets)
        assert all(n==480 and f==0 for _,_,n,f in packets)
        assert sum(p[2] for p in packets) == r["captured_frames"]
        first, last = packets[0][1], packets[-1][1]
        go, stop = r["go_qpc_100ns"], r["stop_qpc_100ns"]
        assert 0 < go and 12_000_000 <= stop-go <= 13_000_000 and last-first >= 11_000_000
        assert -200_000 <= first-go <= 1_000_000 and 0 <= stop-last <= 1_000_000
        errors = [abs((q[1]-p[1])*48000 - p[2]*10_000_000)/48000 for p,q in zip(packets, packets[1:])]
        assert max(errors) <= 10000
        if any(p[0] for p in packets):
            assert all(q[0] == p[0]+p[2] for p,q in zip(packets, packets[1:]))
        else:
            assert r["dropped_frames"] is None
            unknown += 1
        total[0] += c["packets"]
        total[1] += len(packets)
        print(f'  {c["hz"]} Hz meter {c["render_session_peak"]} packets {c["packets"]}/{len(packets)} '
              f'go to stop {(stop-go)/10000} ms, max QPC error {max(errors)} ticks')
        for name, own, other in [("C++", [c["own_peak"]], [c["sibling_peak"]]),
                                 ("Rust", r["own_peak"], r["sibling_peak"])]:
            assert len(own) == len(other) == (1 if name=="C++" else 2)
            assert all(type(v) in (int,float) and isfinite(v) and v>=0 for v in own+other)
            status = ("leak" if max(other)>.64 else "pass" if min(own)>6.4 else
                      "partial" if max(own)>6.4 else "missing")
            if name == "C++" and abs(extra) > 1:
                status = "invalid"
            print("   ",name, status, [round(x,6) for x in own], "foreign", [round(x,6) for x in other])
            counts[name, c["category"], status] += 1
            foreign.extend(other)
            if status != "invalid":
                assert status == ("pass" if c["category"]=="other" else "missing")
print(counts, "max foreign", max(foreign), "packets C++ / Rust", total, "unknown drop counts", unknown)
rows = prompts["trials"]
assert all(set(r) == {"case","calls","prompts"} for r in rows)
calls, non = [r for r in rows if r["calls"]], [r for r in rows if not r["calls"]]
assert sum(r["calls"] for r in calls)==20 and len(non)==20
missed = Counter({r["case"]:r["calls"]-len(r["prompts"]) for r in calls if len(r["prompts"])<r["calls"]})
false = [r["case"] for r in non if r["prompts"]]
duplicates = sum(max(len(r["prompts"])-r["calls"],0) for r in calls)
assert (sum(missed.values()), false, duplicates) == (9, ["duplex lobby","duplex device test"], 0)
assert all(5 <= t <= 11 and pos == ("below" if r["case"]=="space below" else "above")
           for r in rows for t,pos in r["prompts"])
timers = prompts["timer_would_start_seconds"]
assert len(timers)==21 and {k:v for k,v in timers.items() if v} == {"early":[45],"deadline":[300],"race":[300]}
print("Misses", missed, "false alerts", false, "duplicates", duplicates, "timer scenarios", len(timers))
assert not a["summary"]["online_enabled"] and not a["summary"]["timed_start_enabled"]
assert not prompts["timed_start_enabled"] and not prompts["prompt_gate"] and not a["summary"]["synthetic_pass"]
if any(status == "invalid" for _,_,status in counts):
    raise SystemExit("Invalid measurement. Exclude it from signal counts.")
print("Verified evidence. Audio and prompt gates BLOCK. Online and timed start off.")
