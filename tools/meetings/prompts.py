"""Pure one-second synthetic observations, no OS hooks, recording or clock."""
from dataclasses import dataclass, replace


@dataclass(frozen=True)
class Session:
    client: str
    root_pid: int
    launch: int
    pid: int
    endpoint: str
    verified: bool = True
    shared: bool = False

    def family(self):
        if (self.client == "Desk" and self.verified is True and self.shared is False
                and isinstance(self.endpoint, str) and self.endpoint.strip()
                and all(type(v) is int and v > 0 for v in (self.root_pid, self.launch, self.pid))):
            return self.client, self.root_pid, self.launch


@dataclass(frozen=True)
class Snapshot:
    inputs: tuple[Session, ...] = ()
    outputs: tuple[Session, ...] = ()
    opted_in: bool = False
    visible: bool = True
    idle: bool = True
    above: bool = True
    below: bool = True
    ended: bool = False

    def candidate(self):
        if (self.opted_in is not True or self.visible is not True or self.idle is not True
                or self.ended is not False or type(self.above) is not bool
                or type(self.below) is not bool or not (self.above or self.below)):
            return None
        if len(self.inputs) == len(self.outputs) == 1:
            family = self.inputs[0].family()
            if family and family == self.outputs[0].family():
                return self.inputs, self.outputs


class Detector:
    def __init__(self):
        self.source = self.reminder = None
        self.seconds = 0
        self.prompted = self.showing = self.reminded = False

    def second(self, s):
        if s.ended is True:
            self.__init__()
            return None
        source = s.candidate()
        if source != self.source:
            self.source, self.seconds = source, 0
            self.showing, self.reminder = False, None
        if not source:
            return None
        self.seconds += 1
        if (self.seconds == 5 and not self.prompted) or self.seconds == self.reminder:
            self.prompted = self.showing = True
            self.reminder = None
            return "above" if s.above else "below"

    def act(self, action):
        if action in ("skip", "close", "timeout"):
            self.showing, self.reminder = False, None
        if not self.showing:
            return None
        self.showing = False
        if action == "review":
            return "open Meetings"
        if action == "remind" and not self.reminded:
            self.reminded, self.reminder = True, self.seconds + 300


@dataclass(frozen=True)
class Call:
    # Separate hypothetical assurance supplied by main-window review. The
    # detector cannot obtain this identity or verify the remote track.
    identity: str
    source: Session
    mic: str
    verified: bool = False
    remote_verified: bool = False
    visible: bool = True
    blocker: str = ""

    def eligible(self):
        return (self.verified is True and self.remote_verified is True and self.visible is True
                and self.blocker == "" and isinstance(self.source, Session) and self.source.family()
                and all(isinstance(s, str) and s.strip() for s in (self.identity, self.mic)))


class Countdown:
    def __init__(self):
        self.key = None

    def approve(self, live, *, explicit=False):
        if self.key is None and explicit is True and isinstance(live, Call) and live.eligible():
            self.key, self.bound, self.elapsed = object(), live, 0
            return self.key

    def at(self, key, live, seconds, *, cancel=False, start_now=False):
        if key is None or key is not self.key:
            return None
        # A missing visible tick, any changed preflight state or cancellation
        # permanently consumes this ticket, even in the deadline callback.
        if (cancel is not False or type(start_now) is not bool or live != self.bound
                or not live.eligible() or type(seconds) is not int
                or seconds not in (self.elapsed, self.elapsed + 1)):
            self.key = None
            return None
        self.elapsed = seconds
        if start_now or seconds == 300:
            self.key = None
            return "would start"


def observe(parts):
    detector = Detector()
    prompts = []
    t = 0
    for seconds, snapshot in parts:
        for _ in range(seconds):
            t += 1
            position = detector.second(snapshot)
            if position:
                prompts.append([t, position])
    detector.second(Snapshot(ended=True))
    return prompts


def simulate():
    mic = Session("Desk", 11, 100, 12, "usb-in")
    out = Session("Desk", 11, 100, 13, "usb-out")
    both = Snapshot((mic,), (out,), opted_in=True)
    only_in, only_out = replace(both, outputs=()), replace(both, inputs=())
    idle = Snapshot(opted_in=True)
    shared = replace(both, outputs=(replace(out, shared=True),))
    unknown = replace(both, outputs=(replace(out, verified=False),))
    restart = Snapshot((replace(mic, launch=101),), (replace(out, launch=101),), True)
    overlap = Snapshot((mic, replace(mic, root_pid=20, pid=21)),
                       (out, replace(out, root_pid=20, pid=22)), True)
    browser = Snapshot((replace(mic, client="browser"),), (replace(out, client="browser"),), True)
    own = replace(mic, client="Vaak", root_pid=30, pid=31)
    # Expected call counts are used only after observation. Two successive
    # calls with identical metadata have no visible boundary for this detector.
    calls = [
        ("duplex", [(8, both)]), ("five seconds", [(5, both)]),
        ("input late", [(4, only_out), (7, both)]), ("output late", [(3, only_in), (8, both)]),
        ("short call", [(4, both)]), ("muted listener", [(12, only_out)]),
        ("dropout", [(3, both), (2, only_out), (6, both)]),
        ("hidden", [(8, replace(both, visible=False))]),
        ("busy then idle", [(6, replace(both, idle=False)), (5, both)]),
        ("space below", [(7, replace(both, above=False))]),
        ("unknown family", [(7, unknown)]), ("shared", [(9, shared)]),
        ("opted out", [(10, replace(both, opted_in=False))]),
        ("restart", [(6, both), (8, restart)]),
        ("route changes", [(7, both), (6, replace(both, outputs=(replace(out, endpoint="bt"),)))]),
        ("late audio", [(4, idle), (8, both)]), ("overlap", [(8, overlap)]),
        ("same PID handover", [(6, both), (6, both)]),
    ]
    negatives = [
        ("app launch", [(8, idle)]), ("quiet lobby", [(12, only_in)]),
        ("duplex lobby", [(8, both)]), ("ringtone", [(6, only_out)]),
        ("mic test", [(7, only_in)]), ("duplex device test", [(7, both)]),
        ("short test", [(4, both)]), ("browser", [(10, browser)]),
        ("self dictation", [(9, Snapshot((own,), (), True))]),
        ("dictation and ringtone", [(8, Snapshot((own,), (out,), True))]),
        ("media", [(9, only_out)]), ("shared session", [(9, shared)]),
        ("two families", [(10, replace(both, inputs=(replace(mic, root_pid=20),)))]),
        ("PID reuse", [(11, Snapshot((mic,), restart.outputs, True))]),
        ("unverified", [(8, unknown)]), ("overlap", [(8, overlap)]),
        ("interrupted streams", [(3, both), (1, idle), (4, both)]),
        ("input then output", [(6, only_in), (6, only_out)]),
        ("no space", [(9, replace(both, above=False, below=False))]),
        ("approval busy", [(8, replace(both, idle=False))]),
    ]
    trials = []
    for cases, expected in ((calls, 1), (negatives, 0)):
        for name, parts in cases:
            hits = observe(parts)
            count = 2 if expected and name in ("overlap", "same PID handover") else expected
            trials.append(dict(case=name, calls=count, prompts=hits))
    missed = sum(max(row["calls"]-len(row["prompts"]), 0) for row in trials)
    duplicates = sum(max(len(r["prompts"])-r["calls"], 0) for r in trials if r["calls"])
    wrong = sum(bool(r["prompts"]) for r in trials if not r["calls"])
    timer = exercise_timer(Call("reviewed", out, "off", verified=True, remote_verified=True))
    return dict(client="Desk (fictional)", calls=sum(r["calls"] for r in trials),
                noncalls=len(negatives), missed=missed, false_alerts=wrong, duplicates=duplicates,
                prompt_gate=missed <= 1 and wrong <= 1 and not duplicates,
                timed_start_enabled=False, trials=trials, **timer)


def exercise_timer(live):
    at_deadline = {reason: replace(live, blocker=reason) for reason in
                   ("end", "sleep", "lock", "busy", "low disk", "permission revoked",
                    "consent withdrawn", "reload", "overlap")}
    at_deadline.update(hidden=replace(live, visible=False), handover=replace(live, identity="next"),
                       lost=replace(live, verified=False), mic=replace(live, mic="input"),
                       route=replace(live, source=replace(live.source, endpoint="bt")),
                       restart=replace(live, source=replace(live.source, launch=101)))
    results = {}
    for name, current in dict(at_deadline, cancel=live, close=live, deadline=live,
                              early=live, race=live, no_consent=live).items():
        timer = Countdown()
        key = timer.approve(live, explicit=name != "no_consent")
        hits = []
        for t in range(1, 301):
            stop = t == 300 and name in ("cancel", "close")
            immediate = stop or (name == "early" and t == 45) or (name == "race" and t == 300)
            if timer.at(key, current if t == 300 else live, t, cancel=stop, start_now=immediate):
                hits.append(t)
        if timer.at(key, live, 300, start_now=True):
            hits.append(300)
        results[name] = hits
    expected = {"deadline": [300], "early": [45], "race": [300]}
    return dict(timer_would_start_seconds=results,
                unauthorized_would_starts=sum(len(v) for k, v in results.items() if k not in expected),
                timer_checks=all(v == expected.get(k, []) for k, v in results.items()))
