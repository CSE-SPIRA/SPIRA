"""Exercise the milestone runner with an HTTP transport and no live peers."""

from __future__ import annotations

import json
from types import SimpleNamespace

import httpx
import pytest
from spira_contracts.plan import Task

from scripts import order_cases as runner

HOME = "h_matrix"
EID = "ep_123"
T0 = "2026-07-16T09:00:00+09:00"
GUEST = "2026-07-18T17:59:00+09:00"
END = "2026-07-18T20:00:00+09:00"
TASK = {
    "task_id": "t_mood#1", "source": "situation", "way": "run",
    "actions": [{"device": "light_01", "cmd": "color_temp", "value": {"kelvin": 4000}}],
    "trigger": {"event": "guest_arrived", "first_only": True, "window": {"from": GUEST, "to": END}},
    "end": {"on": "event_end", "restore": True},
}
NOTICE = {
    "task_id": "t_fridge#2", "source": "item", "way": "notice",
    "actions": [{"device": "fridge_01", "cmd": "show_notice", "value": "냉장 보관"}],
    "trigger": {"event": "package.brought_in", "released": False},
    "end": {"on": "fridge.door_opened", "or_after": "12h", "restore": False},
}
MOMENTS = [
    {"id": "guest", "kind": "time", "at": GUEST, "event": "guest_arrived", "task_ids": ["t_mood#1"]},
    {"id": "end", "kind": "event", "at": END, "event": "event_end", "task_ids": []},
]
ITEMS = [{"item_id": "it_1", "name": "응원 막대 60cm", "type": "응원 막대", "qty": 1}]
CASE = {
    "id": "watch_party", "title": "경기 함께 보기", "items": ITEMS,
    "expect": {"card": True, "devices_any": ["light_01"], "trigger": "guest_arrived"},
}


class Peers:
    def __init__(self, broken=None):
        self.broken = broken
        self.now = T0
        self.version = 1
        self.reset = False
        self.upload = False
        self.last_calendar = None
        self.kelvin = 3000
        self.notice = None
        self.events = []
        self.commands = []
        self.ledger = []
        self.restoration = []
        self.moments = MOMENTS.copy()

    def response(self, request):
        path = request.url.path
        if request.url.port == 8000:
            if path == "/v1/hub/plans":
                assert request.headers["X-API-Key"] == "hub-token"
                assert request.url.params["household"] == HOME
            elif path != "/v1/demo/clock":
                assert request.headers["Authorization"] == "Bearer app-token"
        if path.startswith("/operator/"):
            assert request.headers["Authorization"].startswith("Basic ")
        data = self.route(request, path)
        return httpx.Response(202 if path == "/v1/orders" else 200, json=data)

    def route(self, request, path):
        if path.endswith("/reset"):
            assert request.method == "POST"
            self.reset = True
            return {"household_id": HOME, "devices": len(self.devices())}
        if path.endswith("/calendar"):
            self.last_calendar, = json.loads(request.content)["events"]
            return {}
        if path.endswith("/status"):
            return {"calendar": [{**self.last_calendar, "tagged": True, "tags": ["경기 관람"]}]}
        if path == "/v1/demo/clock":
            return {"now": self.now}
        if path == "/v1/demo/clock/next":
            assert request.url.params["episode_id"] == EID
            chosen = self.moments.pop(0)
            self.now = chosen["at"]
            return chosen
        if path == "/v1/demo/moments":
            return self.moments
        if path == "/v1/orders":
            assert request.method == "POST" and self.reset
            assert b'name="images"; filename="watch_party.png"' in request.content
            assert b"order-matrix-" in request.content
            self.upload = True
            return {"episode_id": EID, "status": "received"}
        if path == f"/v1/episodes/{EID}":
            assert self.upload
            return {"episode_id": EID, "household_id": HOME, "status": "notified", "shared_at": T0,
                    "item_count": 1, "masked_count": 0, "items": ITEMS, "item_tasks": [], "card_ids": ["nc_1"]}
        if path.endswith("/trace"):
            return {"stages": [
                {"name": "s3", "result": {"bundles": [{"intent_id": "watch_party"}]}},
                {"name": "s4", "result": {"drafts": [TASK, NOTICE]}},
                {"name": "s5", "result": {"plan_version": 1}},
            ]}
        if path.endswith("/cards"):
            assert "since" in request.url.params
            return {"cards": [{
                "card_id": "nc_1", "episode_id": EID, "intent_id": "watch_party", "template": "common.v1",
                "text": "경기 준비", "starts_at": GUEST, "lines": [{
                    "task_id": TASK["task_id"], "text": "조명", "checked": True, "when": {"event": "guest_arrived"},
                    "state": "done" if self.kelvin == 4000 else "scheduled", "end_state": None, "note": None,
                }],
                "summary": {"done": 0, "total": 1, "waiting_for": None}, "stopped": False, "buttons": [],
                "notify": True, "updated_at": self.now,
            }], "server_time": self.now}
        if path == "/v1/hub/plans":
            notice = NOTICE if self.version == 1 else {
                **NOTICE, "trigger": {"event": "package.brought_in", "released": True, "at": T0},
            }
            return {"household_id": HOME, "paused": False, "devices_revision": 1, "plans": [{
                "plan_id": EID, "household_id": HOME, "plan_version": self.version, "devices_revision": 1,
                "sent_at": T0, "tasks": [notice] if self.broken == "draft" else [TASK, notice], "cancelled": [],
            }]}
        if path == "/state":
            return {
                "household": HOME, "devices": [{"device": d["logical_id"]} for d in self.devices()],
                "plan_history": [{"plan_id": EID, "plan_version": self.version, "ack": {
                    "delivered": self.broken != "ack",
                    "packet": {"plan_version": self.version, "status": "admitted", "rejected_tasks": []},
                }}],
                "task_stories": [
                    {"plan_id": EID, "task_id": t["task_id"], "steps": [{"kind": "admitted"}] + [
                        c for c in self.commands if c["task"] == t["task_id"]
                    ]} for t in [TASK, NOTICE]
                ],
                "events": self.events, "ledger": self.ledger, "restoration": self.restoration,
            }
        if path == "/sim/snapshot":
            return {"household_id": HOME, "now": self.now, "devices": self.devices()}
        if path == "/operator/truth":
            return []
        if path == "/operator/home":
            action = json.loads(request.content)["action"]
            if action == "delivery":
                event = "package.brought_in"
                self.version = 2
                self.notice = "냉장 보관"
                self.command(NOTICE, {"show_notice": self.notice}, "run", "notice-1")
            elif action == "guests_arrive":
                event = "guest_arrived"
                self.kelvin = 3500 if self.broken == "state" else 4000
                self.command(TASK, {"color": {"kelvin": 4000}}, "run", "light-1")
            else:
                assert action == "event_end"
                event = "event_end"
                self.kelvin = 3000
                self.command(TASK, {"color": {"kelvin": 3000}}, "restore", "light-2")
                self.restoration.append({"delivered": True, "packet": {
                    "plan_id": EID, "task_id": TASK["task_id"], "at": self.now,
                    "items": [{"device": "light_01", "status": "failed" if self.broken == "restore" else "restored"}],
                }})
            self.events.append({"delivered": True, "packet": [{"type": event, "at": self.now}]})
            return {"applied": True, "occurred_at": self.now}
        raise AssertionError(request.url)

    def devices(self):
        return [
            {"logical_id": light, "target": f"mqtt:{light}", "device_type": device_type,
             "available": True, "observation": "current", "values": values,
             "revisions": {k: version for k in values}}
            for light, device_type, values, version in [
                ("light_01", "light", {"color": {"kelvin": self.kelvin}},
                 "light-2" if self.now == END else "light-1"),
                ("fridge_01", "fridge", {"show_notice": self.notice}, "notice-1"),
                ("washer_01", "washer", {}, ""), ("aircon_01", "air_conditioner", {}, ""),
            ]
        ]

    def command(self, task, desired, phase, revision):
        action, = task["actions"]
        self.commands.append({
            "kind": "command", "phase": phase, "status": "completed", "cmd": action["cmd"],
            "task": task["task_id"], "device": action["device"], "target": f"mqtt:{action['device']}",
            "desired": desired, "at": self.now, "operation_id": revision,
            "read_back": {"observed_at": self.now, "revisions": {k: revision for k in desired}},
        })
        if phase == "run":
            self.ledger.append({"kind": "run", "status": "completed", "operation_id": revision,
                                "read_back": desired, "reports": [{"kind": "run", "delivered": True}]})


@pytest.mark.parametrize(("broken", "stage"), [
    (None, "—"), ("draft", "S5 plan"), ("ack", "S6 Hub ack"),
    ("state", "Simulator state"), ("restore", "S6 restore"),
])
def test_live_case_pipeline(monkeypatch, tmp_path, broken, stage):
    out = tmp_path / "out"
    out.mkdir()
    (out / "watch_party.png").write_bytes(b"test-png")
    monkeypatch.setattr(runner, "CASES", tmp_path)
    peers = Peers(broken)
    for port in ("SERVER_PORT", "HUB_PORT", "SIM_PORT"):
        monkeypatch.delenv(port, raising=False)
    case = {**CASE, "calendar": {"title": "축구 경기 관람", "tag": "경기 관람"}}
    with httpx.Client(transport=httpx.MockTransport(peers.response)) as client:
        live = runner.Live(client, {"SPIRA_HOUSEHOLD_ID": HOME, "SPIRA_APP_TOKEN": "app-token",
                                    "SPIRA_HUB_KEY": "hub-token"}, "operator-token", 0.02, 0.02)
        result = runner.run_case(live, case, True, {"light": {"color_temp": "color"},
                                                   "fridge": {"show_notice": "show_notice"}})
    assert result.outcome == ("FAIL" if broken else "PASS"), result.reason
    assert result.stage == stage
    if not broken:
        assert result.actions == ["light_01.color_temp", "fridge_01.show_notice"]
        assert peers.kelvin == 3000 and peers.now == END and peers.restoration


def test_optional_cooling_and_no_card_expectations():
    task = Task.model_validate(TASK)
    card = SimpleNamespace(intent_id="summer_heat")
    runner.check_expectations({"card_or_device": True, "devices_any": ["aircon_01"]}, [card], [], {})
    runner.check_expectations({"card": False, "allowed_commands": ["show_notice"]},
                              [], [Task.model_validate(NOTICE)], {})
    with pytest.raises(runner.CaseFailure, match="unexpected actions"):
        runner.check_expectations({"card": False, "allowed_commands": ["show_notice"]}, [], [task], {})
    with pytest.raises(runner.CaseFailure, match="event_end"):
        runner.check_expectations({"devices_any": ["light_01"], "trigger": "event_end"}, [], [task], {})


def test_report_format():
    result = runner.Result("groceries", "FAIL", "S3 intent", "bad|cell\nnext line", "ep_123",
                           ["우유"], ["home_party"], ["fridge_01.show_notice"], ["S4 notice: public_text"], 1)
    text = runner.report([result, runner.Result("small_home", "SKIP", "Setup", "small home required")])
    lines = text.splitlines()
    assert len(lines) == 4
    assert lines[0] == "| Case | Result | Episode | S1 items | S3 intent | Cards | S5 plan actions | Stage | Evidence |"
    assert lines[2] == (
        "| groceries | FAIL | ep_123 | 우유 | home_party | 1 | fridge_01.show_notice | S3 intent | "
        "bad\\|cell next line · S4 notice: public_text |"
    )
    assert lines[3] == "| small_home | SKIP | — | — | — | — | — | Setup | small home required |"
