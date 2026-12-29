"""QA replay only. Uses the original QA pair on disk, never opens a device."""
from copy import deepcopy
from dataclasses import replace
import json
from pathlib import Path
import unittest

HERE = Path(__file__).resolve().parent
from evidence import assess
from prompts import Call, Countdown, Detector, Session, Snapshot

BASE = json.loads((HERE / "fixtures/qa-pair.json").read_text())
OUT = Session("Desk", 33, 399, 34, "headset")
VIEW = Snapshot((replace(OUT, pid=35, endpoint="input"),), (OUT,), opted_in=True)
CALL = Call("A", OUT, "off", verified=True, remote_verified=True)


def check(rows, adapter):
    return assess(BASE["modes"], rows)["streams"][0][adapter]["status"]


class Independent(unittest.TestCase):
    def test_non_overlapping_rust_captures(self):
        rows = deepcopy(BASE["streams"])
        stream = rows[0]["rust"]
        for k in ["go_qpc_100ns", "stop_qpc_100ns"]:
            stream[k] += 100_000_000
        for p in stream["raw"]:
            p[1] += 100_000_000
        self.assertEqual(check(rows, "rust"), "invalid")

    def test_malformed_numeric_data(self):
        for adapter, key, bad in [("cpp", "render_session_peak", True), ("cpp", "packets", 2.5),
                                  ("cpp", "bad_timestamps", None), ("rust", "sibling_peak", [False, .05]),
                                  ("rust", "own_peak", [True, 63.])]:
            with self.subTest(key=key):
                rows = deepcopy(BASE["streams"])
                rows[0][adapter][key] = bad
                self.assertEqual(check(rows, adapter), "invalid")

    def test_bad_packets_and_missing_markers(self):
        for fault, expected in [("nan", "invalid"), ("zero", "missing"), ("leak", "leak"),
                                ("one ear", "partial"), ("gap", "invalid"), ("stall", "invalid"),
                                ("silent", "invalid"), ("short", "invalid")]:
            with self.subTest(fault=fault):
                rows = deepcopy(BASE["streams"])
                r = rows[0]["rust"]
                if fault == "nan": r["own_peak"][1] = float("nan")
                if fault == "zero": r["own_peak"] = [0, 0]
                if fault == "leak": r["sibling_peak"][0] = .64001
                if fault == "one ear": r["own_peak"][1] = 6.4
                if fault == "gap": r["raw"][15][1] += 10001
                if fault == "stall": r["raw"][15][0] = 480
                if fault == "short": r["raw"][15].pop()
                if fault == "silent":
                    for p in r["raw"]: p[3] = 2
                self.assertEqual(check(rows, "rust"), expected)

    def test_malformed_approval_and_visibility(self):
        for flag in ["explicit", "visible", "verified", "remote_verified", "opted_in", "start_now"]:
            with self.subTest(flag=flag):
                t, d = Countdown(), Detector()
                if flag == "opted_in":
                    self.assertFalse(any(d.second(replace(VIEW, opted_in="false")) for _ in range(8)))
                elif flag == "start_now":
                    key = t.approve(CALL, explicit=True)
                    self.assertIsNone(t.at(key, CALL, 1, start_now="false"))
                else:
                    c = CALL if flag == "explicit" else replace(CALL, **{flag: "false"})
                    key = t.approve(c, explicit="false" if flag == "explicit" else True)
                    self.assertFalse([i for i in range(1, 301) if t.at(key, c, i)])

    def test_reminder_vs_approval(self):
        for action in ["review", "skip", "close", "timeout", "remind"]:
            d = Detector()
            self.assertEqual([d.second(VIEW) for _ in range(5)], [None]*4 + ["above"])
            self.assertEqual(d.act(action), "open Meetings" if action == "review" else None)
            self.assertEqual([(i,p) for i in range(1, 610) if (p := d.second(VIEW))],
                             [(300, "above")] if action == "remind" else [])
            self.assertIsNone(Countdown().approve(CALL))

    def test_loss_cancel_race_and_stale_ticket(self):
        for live in [replace(CALL, identity="B"), replace(CALL, visible=False), replace(CALL, mic="on"),
                     replace(CALL, blocker="sleep"), replace(CALL, remote_verified=False), CALL]:
            t = Countdown()
            old = t.approve(CALL, explicit=True)
            self.assertIsNotNone(old)
            self.assertFalse(any(t.at(old, CALL, i) for i in range(1, 102)))
            self.assertIsNone(t.at(old, live, 102, cancel=live == CALL, start_now=True))
            self.assertFalse(any(t.at(old, CALL, i, start_now=True) for i in range(102, 301)))
            key = t.approve(CALL, explicit=True)
            self.assertIsNone(t.at(old, CALL, 1, start_now=True))
            self.assertEqual([i for i in range(1, 301) if t.at(key, CALL, i, start_now=i==300)], [300])
            self.assertIsNone(t.at(key, CALL, 300, start_now=True))


if __name__ == "__main__":
    unittest.main(verbosity=2)
