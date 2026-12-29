"""Fail closed on bad trials. Classify measured content independently of playback."""
from collections import Counter
from math import isfinite

SCORE_PAIRS = [("other", "other"), ("comm", "other"), ("other", "comm"),
               ("comm", "comm"), ("other", "other")]
OWN, FOREIGN = 6.4, .64


def number(v):
    # JSON booleans compare equal to 0/1 in Python.
    return type(v) is int or (type(v) is float and isfinite(v))


def baseline(document):
    rows = [s for p in document["pairs"] for s in p["streams"]]
    return {mode: [sum(s["own_peak"] > OWN for s in rows if s["category"] == mode),
                   sum(s["category"] == mode for s in rows)]
            for mode in ["other", "comm"]}


def packet_stats(r):
    # index, QPC (100 ns), frame count, AUDCLNT_BUFFERFLAGS
    raw = r["raw"]
    if not raw or any(len(p) != 4 or any(type(v) is not int or v < 0 for v in p)
                      or not p[2] or p[3] > 7 for p in raw):
        return False
    first, last = raw[0][1], raw[-1][1]
    go, stop = r["go_qpc_100ns"], r["stop_qpc_100ns"]
    # This host supplied only zero positions on process loopback. Keep the
    # frame-loss count unknown in that case and still demand continuous QPC.
    positions = any(p[0] for p in raw)
    device_errors = [b[0]-a[0]-a[2] for a, b in zip(raw, raw[1:])] if positions else []
    qpc_errors = [b[1]-a[1]-round(a[2]*10_000_000/48_000)
                  for a, b in zip(raw, raw[1:])]
    r.update(packets=len(raw), silent_flags=sum(bool(p[3] & 2) for p in raw),
             bad_timestamps=sum(bool(p[3] & 4) for p in raw),
             discontinuity_flags=sum(bool(p[3] & 1) for p in raw),
             first_qpc_100ns=first, last_qpc_100ns=last, qpc_span_ms=(last-first)/10000,
             device_gaps=sum(d > 0 for d in device_errors) if positions else None,
             dropped_frames=sum(d for d in device_errors if d > 0) if positions else None,
             device_overlaps=sum(d < 0 for d in device_errors) if positions else None,
             max_qpc_error_100ns=max(map(abs, qpc_errors), default=0),
             qpc_gaps_over_1ms=sum(d > 10000 for d in qpc_errors))
    return (sum(p[2] for p in raw) == r["captured_frames"]
            and type(go) is int and type(stop) is int
            and 0 < go < stop and 12_000_000 <= stop-go <= 13_000_000
            and -200_000 <= first-go <= 1_000_000 and 0 <= stop-last <= 1_000_000
            and all(a[1] < b[1] for a, b in zip(raw, raw[1:]))
            and not any(device_errors) and r["max_qpc_error_100ns"] <= 10000)


def span_ok(row, stereo):
    # QPC measures first-frame to first-frame. Only the fixed-size C++ fixture
    # needs a mean packet size estimate. Rust supplies the exact final size.
    frames = row["captured_frames"]
    final = row["raw"][-1][2] if stereo else frames / row["packets"]
    span = row["qpc_span_ms"]
    return (number(span) and 1100 <= span <= 1400 and span < frames / 48
            and abs((frames - final) / 48 - span) <= 1)


def score(row, stereo, render_ok):
    status = "invalid"
    row.pop("target_detected", None)
    row.pop("foreign_detected", None)
    try:
        clocks_ok = packet_stats(row) if stereo else True
        own = row["own_peak"] if stereo else [row["own_peak"]]
        sibling = row["sibling_peak"] if stereo else [row["sibling_peak"]]
        counts = ("packets", "silent_flags", "bad_timestamps", "discontinuity_flags", "captured_frames")
        valid = (render_ok and clocks_ok and all(type(row[k]) is int for k in counts)
                 and 2 <= row["packets"] <= row["captured_frames"]
                 and 0 <= row["silent_flags"] <= row["packets"]
                 and not row["bad_timestamps"] and not row["discontinuity_flags"]
                 and span_ok(row, stereo)
                 and len(own) == len(sibling) == (2 if stereo else 1)
                 and all(number(p) and p >= 0 for p in own + sibling)
                 and (row["silent_flags"] < row["packets"] or not any(own + sibling)))
        if valid:
            row["target_detected"] = [v > OWN for v in own]
            row["foreign_detected"] = any(v > FOREIGN for v in sibling)
            if row["foreign_detected"]:
                status = "leak"
            elif all(row["target_detected"]):
                status = "pass"
            elif any(row["target_detected"]):
                status = "partial"
            else:
                status = "missing"
    except (KeyError, TypeError, ValueError, IndexError, OverflowError):
        pass
    row["status"] = status


def paired_qpc(streams):
    # Both Rust workers must cover each other's scheduled 150..750 ms tone.
    # C++ render ticks have a different clock origin.
    try:
        rows = [s["rust"] for s in streams]
        go = [r["go_qpc_100ns"] for r in rows]
        return (all(type(t) is int and t > 0 for t in go)
                and max(go) - min(go) < 1_000_000
                and max(r["raw"][0][1] for r in rows) <= min(go) + 1_500_000
                and min(r["raw"][-1][1] for r in rows) >= max(go) + 7_500_000)
    except (KeyError, IndexError, TypeError):
        return False


def assess(modes, streams):
    left, right = (s["cpp"] for s in streams)
    starts = [c.get("render_start_ms") for c in (left, right)]
    skew = abs(starts[0]-starts[1]) if all(type(t) is int and t > 0 for t in starts) else None
    render_ok = skew is not None and skew < 100 and all(
        all(type(c.get(k)) is int for k in ("hz", "rendered_frames", "final_padding"))
        and c.get("category") == mode and c["hz"] == hz and c["rendered_frames"] == 28800
        and c["final_padding"] == 0 and number(c.get("render_session_peak"))
        and 0 < c["render_session_peak"] <= 1
        for c, mode, hz in zip((left, right), modes, (1000, 1740), strict=True))
    qpc_ok = paired_qpc(streams)
    for s in streams:
        score(s["cpp"], False, render_ok)
        score(s["rust"], True, render_ok and qpc_ok)
    return dict(modes=modes, start_difference_ms=skew, render_ok=render_ok,
                paired_qpc_ok=qpc_ok, streams=streams)


def summarize(pairs):
    ok = [tuple(p["modes"]) for p in pairs] == SCORE_PAIRS
    result = {}
    for adapter in ("cpp", "rust"):
        result[adapter] = {}
        for mode, expected in [("other", 6), ("comm", 4)]:
            statuses = Counter(s[adapter]["status"] for p in pairs
                               for s, m in zip(p["streams"], p["modes"]) if m == mode)
            result[adapter][mode] = dict(statuses)
            ok &= statuses == {"pass": expected}
    return dict(synthetic_pass=ok, online_enabled=False, timed_start_enabled=False, **result)
