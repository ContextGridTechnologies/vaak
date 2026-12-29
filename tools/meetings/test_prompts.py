import unittest
from dataclasses import replace

from prompts import Call, Countdown, Detector, Session, Snapshot, simulate

IN = Session("Desk", 11, 100, 12, "input")
OUT = Session("Desk", 11, 100, 13, "output")
BOTH = Snapshot((IN,), (OUT,), opted_in=True)
LIVE = Call("specific-call", OUT, "off", verified=True, remote_verified=True)


class PromptTests(unittest.TestCase):
    def test_text_is_not_opt_in_or_visibility(self):
        for field in ("opted_in", "visible", "idle", "above", "below", "ended"):
            d = Detector()
            s = replace(BOTH, **{field: "false"})
            self.assertFalse(any(d.second(s) for _ in range(6)))

    def test_only_matching_verified_family_for_five_full_seconds(self):
        for bad in [Snapshot(), replace(BOTH, opted_in=False), replace(BOTH, inputs=()),
                    replace(BOTH, outputs=()), replace(BOTH, idle=False),
                    replace(BOTH, visible=False), replace(BOTH, outputs=(OUT, OUT)),
                    replace(BOTH, outputs=(replace(OUT, shared=True),)),
                    replace(BOTH, inputs=(replace(IN, launch=999),)),
                    replace(BOTH, inputs=(replace(IN, verified=False),))]:
            d = Detector()
            self.assertFalse(any(d.second(bad) for _ in range(10)))
            self.assertFalse(any(d.second(BOTH) for _ in range(4)))
            self.assertIsNone(d.second(bad))
            self.assertFalse(any(d.second(BOTH) for _ in range(4)))
            self.assertEqual(d.second(BOTH), "above")
            self.assertFalse(any(d.second(BOTH) for _ in range(305)))

    def test_dismissal_priority_and_confirmed_end(self):
        s = replace(BOTH, above=False)
        for action in ("skip", "close", "timeout", "review"):
            d = Detector()
            self.assertEqual([d.second(s) for _ in range(5)][-1], "below")
            self.assertEqual(d.act(action), "open Meetings" if action == "review" else None)
            self.assertFalse(any(d.second(s) for _ in range(305)))
            d.second(replace(s, inputs=()))
            self.assertFalse(any(d.second(s) for _ in range(8)))
            d.second(Snapshot(ended=True))
            self.assertEqual([d.second(BOTH) for _ in range(5)][-1], "above")

    def test_reminder_rechecks_once_and_never_starts(self):
        for changed in [BOTH, Snapshot(ended=True), replace(BOTH, visible=False),
                        replace(BOTH, outputs=(replace(OUT, endpoint="new"),))]:
            d = Detector()
            for _ in range(5):
                d.second(BOTH)
            d.act("remind")
            self.assertFalse(any(d.second(BOTH) for _ in range(299)))
            self.assertEqual(d.second(changed), "above" if changed == BOTH else None)
            if not changed.ended:
                d.act("remind")
                self.assertFalse(any(d.second(BOTH) for _ in range(301)))

    def test_noncall_and_call_can_look_identical(self):
        report = simulate()
        self.assertEqual((report["calls"], report["noncalls"]), (20, 20))
        self.assertGreater(report["missed"], 0)
        self.assertGreater(report["false_alerts"], 0)
        self.assertEqual(report["duplicates"], 0)
        self.assertFalse(report["prompt_gate"])
        self.assertEqual(report["unauthorized_would_starts"], 0)


class AuthorizationTests(unittest.TestCase):
    def test_only_boolean_authorization_and_valid_callbacks(self):
        for bad in ("false", 1, None):
            self.assertIsNone(Countdown().approve(LIVE, explicit=bad))
            cases = [replace(LIVE, **{k: bad}) for k in ("verified", "visible", "remote_verified")]
            cases.append(replace(LIVE, source=replace(OUT, verified=bad)))
            for state in cases:
                self.assertIsNone(Countdown().approve(state, explicit=True))
                t = Countdown()
                key = t.approve(LIVE, explicit=True)
                self.assertIsNone(t.at(key, state, 1, start_now=True))
                self.assertIsNone(t.at(key, LIVE, 1, start_now=True))
            for event in (dict(start_now=bad), dict(cancel=bad)):
                t = Countdown()
                key = t.approve(LIVE, explicit=True)
                self.assertIsNone(t.at(key, LIVE, 1, **event))
                self.assertIsNone(t.at(key, LIVE, 1, start_now=True))

    def test_metadata_or_os_permission_cannot_arm(self):
        timer = Countdown()
        self.assertIsNone(timer.approve(LIVE))
        for bad in [replace(LIVE, identity=""), replace(LIVE, verified=False),
                    replace(LIVE, remote_verified=False), replace(LIVE, visible=False),
                    replace(LIVE, source=replace(OUT, shared=True)),
                    replace(LIVE, source=replace(OUT, client="browser"))]:
            self.assertIsNone(timer.approve(bad, explicit=True))
        self.assertIsNone(timer.at(None, LIVE, 300))

    def test_cancel_or_loss_at_deadline_kills_stale_callbacks(self):
        for changed in [replace(LIVE, visible=False), replace(LIVE, identity="next"),
                        replace(LIVE, source=replace(OUT, launch=101)),
                        replace(LIVE, source=replace(OUT, endpoint="other")),
                        replace(LIVE, mic="new"), replace(LIVE, remote_verified=False),
                        replace(LIVE, verified=False), replace(LIVE, blocker="lock"),
                        replace(LIVE, blocker="call ended"), replace(LIVE, blocker="sleep"),
                        LIVE]:
            t = Countdown()
            key = t.approve(LIVE, explicit=True)
            self.assertIsNotNone(key)
            for elapsed in range(1, 300):
                self.assertIsNone(t.at(key, LIVE, elapsed))
            self.assertIsNone(t.at(key, changed, 300, cancel=changed == LIVE, start_now=True))
            self.assertIsNone(t.at(key, LIVE, 300))

    def test_one_use_and_no_restoring_an_old_grant(self):
        t = Countdown()
        old = t.approve(LIVE, explicit=True)
        t.at(old, LIVE, 1, cancel=True)
        key = t.approve(LIVE, explicit=True)
        self.assertIsNone(t.at(old, LIVE, 300, start_now=True))
        for elapsed in range(1, 300):
            self.assertIsNone(t.at(key, LIVE, elapsed))
        self.assertEqual(t.at(key, LIVE, 300, start_now=True), "would start")
        self.assertIsNone(t.at(key, LIVE, 300))
        current = t.approve(LIVE, explicit=True)
        self.assertIsNone(t.at(current, LIVE, 300))
        self.assertIsNone(t.at(current, LIVE, 1, start_now=True))
