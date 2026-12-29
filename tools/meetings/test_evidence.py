"""These tests never launch Windows audio workers."""
import json
import unittest
from pathlib import Path

from evidence import SCORE_PAIRS, assess, baseline, summarize


def clean(category, hz):
    return {
        "cpp": dict(category=category, hz=hz, render_session_peak=.0019531,
                    rendered_frames=28800, final_padding=0, render_start_ms=1000,
                    captured_frames=58560, packets=122, qpc_span_ms=1210.,
                    bad_timestamps=0, discontinuity_flags=0, silent_flags=0,
                    own_peak=63., sibling_peak=.05),
        "rust": dict(captured_frames=58560, own_peak=[63., 63.], sibling_peak=[.05, .05],
                     go_qpc_100ns=10000000, stop_qpc_100ns=22500000,
                     raw=[[i*480, 10100000+i*100000, 480, 0] for i in range(122)])
    }


def observe():
    return [clean("other", 1000), clean("other", 1740)]


class Measurements(unittest.TestCase):
    def test_originals_recounted_from_peaks(self):
        original = json.loads((Path(__file__).parent / "fixtures/loopback-results.json").read_text())
        for pair in original["pairs"]:
            for item in pair["streams"]:
                item["detected"] = not item["detected"]
        self.assertEqual(baseline(original), {"other": [6, 6], "comm": [0, 4]})

    def test_all_ten_required(self):
        results = [assess(pair, [clean(pair[0], 1000), clean(pair[1], 1740)])
                   for pair in SCORE_PAIRS]
        self.assertTrue(summarize(results)["synthetic_pass"])
        self.assertFalse(summarize(results[:-1])["synthetic_pass"])
        results[4] = results[2]
        self.assertFalse(summarize(results)["synthetic_pass"])

    def test_silent_packets_are_missing(self):
        rows = observe()
        rows[0]["rust"].update(own_peak=[0., 0.], sibling_peak=[0., 0.])
        for packet in rows[0]["rust"]["raw"]:
            packet[3] = 2
        r = assess(SCORE_PAIRS[0], rows)["streams"][0]["rust"]
        self.assertEqual((r["silent_flags"], r["status"]), (122, "missing"))

    def test_all_silent_packet_flags_cannot_support_a_nonzero_peak(self):
        rows = observe()
        for packet in rows[0]["rust"]["raw"]:
            packet[3] = 2
        status = assess(SCORE_PAIRS[0], rows)["streams"][0]["rust"]["status"]
        self.assertEqual(status, "invalid")

    def test_each_channel_and_threshold(self):
        for left, right, other, expected in [
            (6.41, 6.41, .64, "pass"), (6.4, 6.4, 0., "missing"),
            (63., .01, .01, "partial"), (.01, 63., .01, "partial"),
            (63., 63., .641, "leak"), (.05, .05, 63., "leak"),
            (float("nan"), 63., .05, "invalid"), (-9., 63., .05, "invalid"),
        ]:
            with self.subTest(values=(left, right, other)):
                rows = observe()
                rows[0]["rust"].update(own_peak=[left, right], sibling_peak=[.05, other])
                r = assess(SCORE_PAIRS[0], rows)["streams"][0]["rust"]
                self.assertEqual(r["status"], expected)

    def test_bad_render_or_mismatch_invalidates_both_controls(self):
        for key, bad in [("render_session_peak", 0), ("render_session_peak", True),
                         ("render_start_ms", 1100), ("final_padding", False),
                         ("rendered_frames", 0), ("final_padding", 1), ("hz", 1740),
                         ("category", "comm")]:
            with self.subTest(key=key):
                rows = observe()
                rows[0]["cpp"][key] = bad
                p = assess(SCORE_PAIRS[0], rows)
                for stream in p["streams"]:
                    for adapter in ["cpp", "rust"]:
                        self.assertEqual(stream[adapter]["status"], "invalid")

    def test_invalid_types_do_not_count_as_numbers_or_clear_flags(self):
        for adapter, field, bad in [
            ("cpp", "packets", 2.5), ("cpp", "bad_timestamps", None),
            ("cpp", "discontinuity_flags", False), ("cpp", "captured_frames", 58560.0),
            ("rust", "own_peak", [True, 63.]), ("rust", "sibling_peak", [False, .05]),
            ("rust", "stop_qpc_100ns", 22500000.0),
        ]:
            with self.subTest(field=field):
                rows = observe()
                rows[0][adapter][field] = bad
                assess(SCORE_PAIRS[0], rows)
                self.assertEqual(rows[0][adapter]["status"], "invalid")

    def test_pair_requires_shared_qpc_window_and_strict_skew(self):
        for shift, expected in [(999999, "pass"), (1000000, "invalid"), (100000000, "invalid")]:
            rows = observe()
            r = rows[0]["rust"]
            r["go_qpc_100ns"] += shift
            r["stop_qpc_100ns"] += shift
            for packet in r["raw"]:
                packet[1] += shift
            assess(SCORE_PAIRS[0], rows)
            for row in rows:
                self.assertEqual(row["rust"]["status"], expected)
                self.assertEqual(row["cpp"]["status"], "pass")

    def test_bad_capture_never_counts_as_missing(self):
        for change in [lambda r: r.update(raw=[]),
                       lambda r: r.update(captured_frames=0),
                       lambda r: r.update(own_peak=[0.]),
                       lambda r: r.update(stop_qpc_100ns=0),
                       lambda r: r["raw"][3].__setitem__(3, 1),
                       lambda r: r["raw"][3].__setitem__(3, 4),
                       lambda r: r["raw"][3].__setitem__(0, 1500),
                       lambda r: r["raw"][3].__setitem__(0, 960),
                       lambda r: r["raw"][3].__setitem__(1, 1),
                       lambda r: r["raw"][3].__setitem__(1, 10425000)]:
            rows = observe()
            r = rows[0]["rust"]
            r["own_peak"] = [0., 0.]
            change(r)
            self.assertEqual(assess(SCORE_PAIRS[0], rows)["streams"][0]["rust"]["status"],
                             "invalid")

    def test_cpp_capture_invalid(self):
        for key in ["packets", "captured_frames", "qpc_span_ms", "bad_timestamps",
                    "discontinuity_flags"]:
            rows = observe()
            rows[0]["cpp"][key] = 1
            self.assertEqual(assess(SCORE_PAIRS[0], rows)["streams"][0]["cpp"]["status"],
                             "invalid")

    def test_cpp_span_ends_at_the_start_of_last_packet(self):
        for span, expected in [(1211., "pass"), (1211.1, "invalid"), (1220., "invalid")]:
            rows = observe()
            rows[0]["cpp"]["qpc_span_ms"] = span
            assess(SCORE_PAIRS[0], rows)
            self.assertEqual(rows[0]["cpp"]["status"], expected)

    def test_zero_device_positions_have_unknown_drops_and_require_good_qpc(self):
        rows = observe()
        r = rows[0]["rust"]
        for packet in r["raw"]:
            packet[0] = 0
        assess(SCORE_PAIRS[0], rows)
        self.assertEqual(r["status"], "pass")
        self.assertIsNone(r["dropped_frames"])
        r["raw"][8][1] += 25000
        assess(SCORE_PAIRS[0], rows)
        self.assertEqual(r["status"], "invalid")
