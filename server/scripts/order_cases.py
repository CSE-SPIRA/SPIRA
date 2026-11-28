#!/usr/bin/env python3
"""Check App order shares through the running live Server, Hub and Simulator."""

from __future__ import annotations

import argparse
import json
import os
import shlex
import sys
import time
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path
from uuid import uuid4
from zoneinfo import ZoneInfo

import httpx
from pydantic import ValidationError
from spira_contracts.ack import Ack
from spira_contracts.calendar import Calendar, Event
from spira_contracts.cards_response import CardsResponse
from spira_contracts.episode import Episode
from spira_contracts.memory import Memory
from spira_contracts.order_accepted import OrderAccepted
from spira_contracts.plan import Action, EventTrigger, Plan, Task
from spira_contracts.plan_pull import PlanPull
from spira_contracts.rationale import Rationale

SERVER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVER))

from spira_server.config import load_yaml  # noqa: E402

CASES = SERVER / "dev" / "cases"
DEMO_HOME = SERVER / "dev" / "home.demo.yaml"
SMALL_HOME = CASES / "home-small.yaml"
INSTALLATION = SERVER / "out" / "peers" / "installation.json"
JUDGED = {"notified", "closed", "read_failed", "held", "judged", "paused_skip"}
RAMP_SECONDS = 6
NEXT_LEAD_SECONDS = 20  # server/spec.md §12.6 and demo_clock_routes.LEAD_S


class CaseFailure(Exception):
    def __init__(self, stage: str, reason: str):
        super().__init__(reason)
        self.stage = stage


@dataclass
class Result:
    case: str
    outcome: str = "PASS"
    stage: str = "—"
    reason: str = ""
    episode: str = "—"
    items: list[str] = field(default_factory=list)
    intents: list[str] = field(default_factory=list)
    actions: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    cards: int | None = None


def report(results: list[Result]) -> str:
    def cell(value):
        return " ".join(str(value).replace("|", r"\|").splitlines())

    rows = [
        "| Case | Result | Episode | S1 items | S3 intent | Cards | S5 plan actions | Stage | Evidence |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for r in results:
        values = [r.case, r.outcome, r.episode, ", ".join(r.items) or "—", ", ".join(r.intents) or "—",
                  r.cards if r.cards is not None else "—", ", ".join(r.actions) or "—", r.stage,
                  " · ".join(x for x in [r.reason, *r.notes] if x) or "—"]
        rows.append("| " + " | ".join(map(cell, values)) + " |")
    return "\n".join(rows) + "\n"


def event_trigger(task: Task, event: str) -> bool:
    return isinstance(task.trigger, EventTrigger) and task.trigger.event == event


def action_signature(action: Action) -> tuple:
    return action.device, action.cmd, json.dumps(action.value, sort_keys=True)


def check_drafts(drafts: list[dict], dropped: dict, tasks: list[Task], lines: dict,
                 rooms: dict[str, str] | None = None) -> None:
    planned = {t.task_id: t for t in tasks}
    for draft in drafts:
        task_id = draft["task_id"]
        if task_id in planned:
            room = draft.get("target_room")
            before = Counter(action_signature(Action.model_validate(a)) for a in draft["actions"]
                             if room is None or (rooms or {}).get(a["device"]) == room)
            after = Counter(action_signature(a) for a in planned[task_id].actions)
            if before != after:
                raise CaseFailure("S5 plan", f"{task_id} changed or lost actions between S4 and S5: "
                                  f"lost {list((before - after).elements())}, "
                                  f"added {list((after - before).elements())}")
        elif task_id not in dropped and not (task_id in lines and lines[task_id].state == "held"):
            raise CaseFailure("S5 plan", f"S4 draft {task_id} missing from plan, held lines and recorded drops")


def check_expectations(expect: dict, cards: list, tasks: list[Task], traces: dict) -> None:
    actions = [(t, a) for t in tasks for a in t.actions]
    s3 = traces.get("s3", {})
    intents = {card.intent_id for card in cards} | {b.get("intent_id") for b in s3.get("bundles") or []}
    drafts = traces.get("s4", {}).get("drafts") or []
    draft_stage = "S3 intent" if s3 and not s3.get("bundles") else "S4 drafts"
    card_stage = draft_stage
    if any(d["source"] == "situation" for d in drafts):
        card_stage = "S5 plan"
    if "card" in expect and bool(cards) != expect["card"]:
        stage = card_stage if expect["card"] else "S3 intent"
        raise CaseFailure(stage, f"expected {'a card' if expect['card'] else 'no card'}, saw {len(cards)}")
    if expect.get("intent") and expect["intent"] not in intents:
        actual = ", ".join(sorted(intents)) or "no card intent"
        raise CaseFailure("S3 intent", f"expected {expect['intent']}, saw {actual}")
    if expect.get("situation_action") and not any(t.source == "situation" for t, _ in actions):
        stage = "S5 plan" if any(d["source"] == "situation" for d in drafts) else draft_stage
        raise CaseFailure(stage, "expected a published situation action")
    wanted = set(expect.get("devices_any", []))
    way, trigger = expect.get("way"), expect.get("trigger")
    matches = any(a.device in wanted and (not way or t.way == way)
                  and (not trigger or event_trigger(t, trigger)) for t, a in actions)
    if wanted and not matches and not (expect.get("card_or_device") and cards):
        drafted_match = any(a["device"] in wanted and (not way or d["way"] == way)
                            and (not trigger or (d.get("trigger") or {}).get("event") == trigger)
                            for d in drafts for a in d["actions"])
        stage = "S5 plan" if drafted_match else draft_stage
        qualifiers = " ".join(expect[key] for key in ("way", "trigger") if key in expect)
        raise CaseFailure(stage, f"expected {'a card or ' if expect.get('card_or_device') else ''}"
                          f"an action on {', '.join(sorted(wanted))} {qualifiers}".rstrip())
    if expect.get("stop_cleaner") and not any(t.source == "situation" and a.cmd == "clean" for t, a in actions):
        drafted_clean = any(d["source"] == "situation" and any(a["cmd"] == "clean" for a in d["actions"])
                            for d in drafts)
        stage = "S5 plan" if drafted_clean else draft_stage
        raise CaseFailure(stage, "no situation cleaner run for the person to stop")
    if "allowed_commands" in expect:
        unexpected = sorted({f"{a.device}.{a.cmd}" for _, a in actions if a.cmd not in expect["allowed_commands"]})
        if unexpected:
            raise CaseFailure("S5 plan", f"unexpected actions: {', '.join(unexpected)}")


def contains(values: dict, desired: dict) -> bool:
    return all(key in values and values[key] == value for key, value in desired.items())


def properties(bindings: dict, action: Action) -> dict:
    mapping = bindings.get(action.device, {}).get("commands", {}).get(action.cmd)
    if isinstance(mapping, str):
        return {mapping: action.value}
    if mapping and "fixed" in mapping:
        return mapping["fixed"]
    if mapping and "properties" in mapping:
        return {prop: action.value[param] for param, prop in mapping["properties"].items()}
    raise CaseFailure("S6 Hub execution", f"no binding for {action.device}.{action.cmd}")


def parse_at(value: str) -> datetime:
    return datetime.fromisoformat(value)


def duration(value: str | None) -> timedelta:
    if not value:
        return timedelta()
    return timedelta(seconds=int(value[:-1]) * {"m": 60, "h": 3600}[value[-1]])


class Live:
    def __init__(self, client: httpx.Client, env: dict, token: str, timeout: float, peer_timeout: float):
        self.client = client
        self.urls = {name: f"http://127.0.0.1:{int(os.getenv(var, port))}" for name, var, port in
                     [("server", "SERVER_PORT", "8000"), ("sim", "SIM_PORT", "8730"), ("hub", "HUB_PORT", "8088")]}
        self.home = env["SPIRA_HOUSEHOLD_ID"]
        self.app_headers = {"Authorization": f"Bearer {env['SPIRA_APP_TOKEN']}"}
        self.hub_headers = {"X-API-Key": env["SPIRA_HUB_KEY"]}
        self.operator = ("operator", token)
        self.timeout = timeout
        self.peer_timeout = peer_timeout

    def request(self, stage, peer, method, path, *, optional_404=False, model=None, **kwargs):
        try:
            response = self.client.request(method, self.urls[peer] + path, **kwargs)
            if optional_404 and response.status_code == 404:
                return None
            response.raise_for_status()
            body = response.json()
            return model.model_validate(body) if model else body
        except (httpx.HTTPError, ValidationError, ValueError) as error:
            if isinstance(error, httpx.HTTPStatusError):
                detail = f"HTTP {error.response.status_code}"
            else:
                detail = type(error).__name__
            raise CaseFailure(stage, f"{peer} {method} {path}: {detail}") from error

    def app(self, stage, path, method="GET", **kwargs):
        return self.request(stage, "server", method, path, headers=self.app_headers, **kwargs)

    def hub(self):
        return self.request("S6 Hub", "hub", "GET", "/state")

    def simulator(self):
        return self.request("Simulator state", "sim", "GET", "/sim/snapshot")

    def operate(self, path, method="POST", **kwargs):
        return self.request("Simulator operator", "sim", method, path, auth=self.operator, **kwargs)

    def clock(self):
        return self.app("Demo clock", "/v1/demo/clock")

    def plan(self, eid):
        pull = self.request("S5 plan", "server", "GET", "/v1/hub/plans", headers=self.hub_headers,
                            params={"household": self.home}, model=PlanPull)
        if pull.paused:
            raise CaseFailure("S5 plan", "demo home is paused")
        return next((p for p in pull.plans if p.plan_id == eid), None)

    def cards(self, eid, since):
        body = self.app("S5 cards", f"/v1/households/{self.home}/cards", params={"since": since}, model=CardsResponse)
        return [c for c in body.cards if c.episode_id == eid]

    def trace(self, eid):
        body = self.app("Server trace", f"/v1/demo/episodes/{eid}/trace", optional_404=True)
        return {s["name"]: s["result"] or {} for s in body["stages"]} if body else {}

    def wait(self, stage, reason, read, *, timeout=None, interval=0.5):
        deadline = time.monotonic() + (self.peer_timeout if timeout is None else timeout)
        while True:
            if value := read():
                return value
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                if callable(reason):
                    raise reason()
                raise CaseFailure(stage, reason)
            time.sleep(min(interval, remaining))

    def seed_calendar(self, entry):
        # Use the App's calendar path so the real calendar tagger and S3 supply the schedule.
        now = parse_at(self.clock()["now"]).astimezone(ZoneInfo("Asia/Seoul"))
        start = (now + timedelta(days=2)).replace(hour=18, minute=0, second=0, microsecond=0)
        event = Event(id="order-matrix", title=entry["title"], start=start.isoformat(),
                      end=(start + timedelta(hours=2)).isoformat())
        self.app("S2 calendar", f"/v1/households/{self.home}/calendar", "PUT",
                 json=Calendar(events=[event]).model_dump(mode="json"))

        def tagged():
            status = self.app("S2 calendar", f"/v1/demo/households/{self.home}/status")
            match = next((e for e in status["calendar"] if e["id"] == event.id and e["start"] == event.start
                          and e["tagged"]), None)
            if match and entry["tag"] not in match["tags"]:
                raise CaseFailure("S2 calendar", f"expected tag {entry['tag']}, saw {match['tags']}")
            return match

        self.wait("S2 calendar", f"calendar tagger did not finish for {entry['tag']}", tagged, timeout=self.timeout)

    def advance(self, at, moment=None, eid=None):
        now = parse_at(self.clock()["now"])
        if at <= now:
            return
        lead = timedelta(seconds=NEXT_LEAD_SECONDS if moment and moment["kind"] == "time" else 0)
        if moment and at - lead > now + timedelta(seconds=1):
            selected = self.app("Demo clock", "/v1/demo/clock/next", "POST", params={"episode_id": eid},
                                json={"over_seconds": RAMP_SECONDS}, optional_404=True)
            if selected and (selected["at"], selected["event"]) != (moment["at"], moment["event"]):
                raise CaseFailure("Demo clock", f"expected moment {moment['id']}, advanced to {selected['id']}")
            if selected:
                self.wait("Demo clock", f"story clock did not reach {at.isoformat()}",
                          lambda: parse_at(self.clock()["now"]) >= at)
                return
        if at > parse_at(self.clock()["now"]) + timedelta(seconds=RAMP_SECONDS):
            self.app("Demo clock", "/v1/demo/clock", "POST",
                     json={"advance_to": at.isoformat(), "over_seconds": RAMP_SECONDS})
        self.wait("Demo clock", f"story clock did not reach {at.isoformat()}",
                  lambda: parse_at(self.clock()["now"]) >= at)

    def acknowledged(self, plan: Plan):
        def ack():
            state = self.hub()
            row = next((v["ack"] for v in state["plan_history"] if v["plan_id"] == plan.plan_id
                        and v["plan_version"] == plan.plan_version), None)
            if row is None:
                return None
            packet = Ack.model_validate(row["packet"])
            if packet.status == "rejected" or packet.rejected_tasks:
                rejected = ", ".join(f"{t.task_id} ({t.reason})" for t in packet.rejected_tasks)
                raise CaseFailure("S6 Hub ack", f"Hub rejected plan v{plan.plan_version}: {rejected or 'whole plan'}")
            return row["delivered"]

        self.wait("S6 Hub ack", f"no delivered ack for plan v{plan.plan_version}", ack)


class ExecutionCheck:
    def __init__(self, live: Live, plan: Plan, snapshot: dict, bindings: dict, since: str, stop_cleaner: bool):
        self.live = live
        self.plan = plan
        self.since = since
        self.devices = {d["logical_id"]: d for d in snapshot["devices"]}
        self.bindings = bindings
        self.stop_cleaner = stop_cleaner
        self.stopped = set()
        self.runs = {}
        self.operations = set()
        self.truth_cursor = 0
        self.truth = []
        # Discard journal entries from earlier cases, even after the story clock resets.
        self.read_truth()
        self.truth.clear()

    def read_truth(self):
        while True:
            rows = self.live.operate("/operator/truth", "GET", params={"after": self.truth_cursor, "limit": 1000})
            if rows:
                self.truth_cursor = rows[-1]["sequence"]
                self.truth.extend(rows)
            if len(rows) < 1000:
                return

    def story(self, state, task):
        return next((s["steps"] for s in state["task_stories"] if s["plan_id"] == self.plan.plan_id
                     and s["task_id"] == task.task_id), [])

    def effect(self, row, desired, devices, ledger):
        device = devices.get(row["device"], {})
        revisions = (row.get("read_back") or {}).get("revisions") or {}
        # Multiple commands may share a moment and replace a property before the next snapshot.
        # The Simulator journal retains each transition, including the overwritten ones.
        if ledger:
            read_at = (row.get("read_back") or {}).get("observed_at") or ledger["at"]
            lower = parse_at(row["at"]) - timedelta(seconds=1)
            for event in self.truth:
                if (event["target"] == row["target"] and event["actor"] == "spira"
                        and lower <= parse_at(event["occurred_at"]) <= parse_at(read_at)
                        and contains(event["after"], desired) and not contains(event["before"], desired)):
                    return event
        if (device.get("observation") == "current" and device.get("available") and desired.keys() <= revisions.keys()
                and contains(device["revisions"], {k: revisions[k] for k in desired})
                and contains(device["values"], desired)):
            return None
        return False

    def verify_runs(self, tasks: list[Task]) -> None:
        remaining = {(t.task_id, i): (t, a) for t in tasks for i, a in enumerate(t.actions)
                     if (t.task_id, i) not in self.runs}
        if not remaining:
            return
        stage, reason = "S6 Hub execution", "no matching run evidence"

        def observed():
            nonlocal stage, reason
            state = self.live.hub()
            snapshot = {d["logical_id"]: d for d in self.live.simulator()["devices"]}
            self.read_truth()
            for key, (task, action) in list(remaining.items()):
                label = f"{task.task_id} {action.device}.{action.cmd}"
                if action.device not in self.devices:
                    raise CaseFailure("Simulator state", f"device absent: {action.device}")
                desired = properties(self.bindings, action)
                steps = self.story(state, task)
                if not any(s["kind"] == "admitted" for s in steps):
                    stage, reason = "S6 Hub ack", f"{label} absent from Hub admission records"
                    continue
                candidates = [s for s in steps if s["kind"] in ("execution_block", "command")
                              and s["phase"] == "run" and s["device"] == action.device and s["cmd"] == action.cmd
                              and s["operation_id"] not in self.operations]
                row = next((s for s in candidates if s["desired"] == desired), None)
                stage, reason = "S6 Hub execution", f"{label} never confirmed by the Hub"
                if row is None and candidates:
                    possible = candidates[0]
                    reason = f"{label}: {possible['status']} ({possible.get('reason') or possible['desired']!r})"
                    if possible["kind"] == "execution_block":
                        raise CaseFailure(stage, reason)
                if row is None or row["status"] == "dispatching":
                    continue
                interrupt = self.stop_cleaner and task.source == "situation" and action.cmd == "clean"
                expected_status = "running" if interrupt else "completed"
                if row["status"] != expected_status:
                    if row["status"] == "running" and not interrupt:
                        continue
                    raise CaseFailure(stage, f"{label}: {row['status']} ({row.get('reason') or 'no reason'})")
                run = next((x for x in state["ledger"] if x["kind"] == "run"
                            and x.get("operation_id") == row["operation_id"]
                            and x["status"] == expected_status and any(
                                r["kind"] == "run" and r["delivered"] for r in x["reports"])), None)
                if run is None:
                    reason = f"{label}: execution result was never delivered to the Server"
                    continue
                if not contains(run.get("read_back") or {}, desired):
                    raise CaseFailure(stage, f"{label}: delivered result lacks the expected read-back {desired!r}")
                stage, reason = "Simulator state", f"{label}: no fresh observation of {desired!r}"
                if row["acknowledgement"] is None:
                    # The Hub completes already-matched actions with its fresh pre-dispatch observation.
                    read_back = row.get("read_back") or {}
                    if not read_back.get("available") or not contains(read_back.get("values", {}), desired):
                        continue
                    effect = None
                else:
                    effect = self.effect(row, desired, snapshot, run)
                if effect is False:
                    continue
                if task.way == "standby":
                    values = effect["after"] if effect else row["read_back"]["values"]
                    if values.get("in_use") or values.get("job_status") == "running":
                        raise CaseFailure(stage, f"{label}: standby started a job")
                self.runs[key] = (row, desired, effect)
                self.operations.add(row["operation_id"])
                del remaining[key]
                if interrupt:
                    self.stop(task, action, snapshot)
            return not remaining

        self.live.wait("S6 Hub execution", lambda: CaseFailure(stage, reason), observed)

    def stop(self, task, action, snapshot):
        device = snapshot[action.device]
        if device["values"].get("job_status") != "running":
            raise CaseFailure("Simulator state", "cleaner completed before the person could stop it")
        self.live.operate("/operator/person", params={"target": device["target"]},
                          headers={"Accept": "application/json"}, data={"person": "엄마", "control": "stop_clean"})

        def stopped():
            world = self.live.simulator()
            return any(d["logical_id"] == action.device
                       and contains(d["values"], {"clean": None, "job_status": "stopped", "in_use": False})
                       for d in world["devices"])

        self.live.wait("Simulator state", "person stop did not stop the running cleaner", stopped)
        self.live.wait("S6 card state", f"{task.task_id} did not become user_changed",
                       lambda: any(line.task_id == task.task_id and line.state == "user_changed"
                                   for c in self.live.cards(self.plan.plan_id, self.since) for line in c.lines))
        self.stopped.add(task.task_id)

    def home_event(self, action, event):
        observed = self.live.operate("/operator/home", json={"action": action})
        at = parse_at(observed["occurred_at"])

        def delivered():
            for row in self.live.hub()["events"]:
                for packet in row["packet"]:
                    if packet["type"] == event and parse_at(packet["at"]) >= at and row["delivered"]:
                        return parse_at(packet["at"])
            return None

        return self.live.wait("S6 Hub event", f"{event} did not reach the Server", delivered)

    def play(self) -> None:
        package = [t for t in self.plan.tasks if event_trigger(t, "package.brought_in")]
        if any(not t.trigger.released for t in package):
            self.home_event("delivery", "package.brought_in")

            def released():
                plan = self.live.plan(self.plan.plan_id)
                if plan and plan.plan_version > self.plan.plan_version:
                    found = {t.task_id for t in plan.tasks if event_trigger(t, "package.brought_in")
                             and t.trigger.released}
                    if all(t.task_id in found for t in package):
                        return plan
                return None

            newer = self.live.wait("S6 package release", "no plan version released all package tasks", released)
            check_drafts([t.model_dump(by_alias=True) for t in self.plan.tasks], {}, newer.tasks, {})
            self.plan = newer
            self.live.acknowledged(newer)
        self.verify_runs(package)

        moments = self.live.app("Demo clock", "/v1/demo/moments", params={"episode_id": self.plan.plan_id})
        events = {"guest_arrived": [], "event_end": []}
        for moment in sorted(moments, key=lambda m: (parse_at(m["at"]), m["event"] == "event_end")):
            at = parse_at(moment["at"])
            self.live.advance(at, moment, self.plan.plan_id)
            event = moment["event"]
            task_ids = set(moment["task_ids"])
            if event in events:
                self.live.wait("Simulator clock", f"Simulator clock did not reach {at.isoformat()}",
                               lambda: parse_at(self.live.simulator()["now"]) >= at)
                operator_action = "guests_arrive" if event == "guest_arrived" else "event_end"
                occurred = self.home_event(operator_action, event)
                events[event].append(occurred)
                task_ids.update(t.task_id for t in self.plan.tasks
                                if event_trigger(t, event) and t.trigger.window
                                and parse_at(t.trigger.window.from_) <= occurred <= parse_at(t.trigger.window.to))
            self.verify_runs([t for t in self.plan.tasks if t.task_id in task_ids])
        # Some plans only expose window openings or time triggers in the moments route.
        self.verify_runs(self.plan.tasks)
        self.verify_restores(events)
        if self.stop_cleaner:
            self.verify_memory()

    def verify_restores(self, events):
        checks = []
        state = self.live.hub()
        for task in self.plan.tasks:
            if not task.end.restore:
                continue
            command, _, _ = self.runs[task.task_id, 0]
            triggered = next((s["at"] for s in self.story(state, task) if s["kind"] == "triggered"), command["at"])
            start = parse_at(triggered)
            end = task.end
            deadlines = [parse_at(t) for t in (end.time, end.or_time) if t]
            if end.or_after:
                deadlines.append(start + duration(end.or_after))
            due = min(deadlines, default=None)
            observed_end = next((t for t in events.get(end.on, []) if t >= start and (not due or t <= due)), None)
            if observed_end:
                due = observed_end + duration(end.after)
            if due is None:
                raise CaseFailure("S6 restore", f"{task.task_id}: no observed end or fallback")
            checks.append((due, task))

        for due, task in sorted(checks, key=lambda entry: entry[0]):
            self.live.advance(due)
            self.verify_restore(task)

    def verify_restore(self, task):
        def restored():
            state = self.live.hub()
            receipt = next((r for r in state["restoration"] if r["packet"]["plan_id"] == self.plan.plan_id
                            and r["packet"]["task_id"] == task.task_id), None)
            if not receipt or not receipt["delivered"]:
                return False
            statuses = {item["device"]: item["status"] for item in receipt["packet"]["items"]}
            steps = self.story(state, task)
            snapshot = {d["logical_id"]: d for d in self.live.simulator()["devices"]}
            self.read_truth()
            for index, action in enumerate(task.actions):
                label = f"{task.task_id} {action.device}"
                command, desired, effect = self.runs[task.task_id, index]
                status = statuses.get(action.device)
                if status == "not_needed" and command["acknowledgement"] is None:
                    continue
                old = effect["before"] if effect else self.devices[action.device]["values"]
                expected = {k: old[k] for k in desired}
                if status == "not_needed" and expected == desired:
                    continue
                if (status == "skipped_user_changed" and task.task_id in self.stopped and action.cmd == "clean"
                        and contains(snapshot[action.device]["values"], {"clean": None, "job_status": "stopped"})):
                    continue
                if status != "restored":
                    raise CaseFailure("S6 restore", f"{label}: {status or 'missing result'}")
                row = next((s for s in reversed(steps) if s["kind"] == "command" and s["phase"] == "restore"
                            and s["device"] == action.device and s["cmd"] == action.cmd), None)
                if not row or row["desired"] != {k: v for k, v in expected.items() if v != desired[k]}:
                    raise CaseFailure("S6 restore", f"{label}: missing or incorrect restore command for {expected!r}")
                if self.effect(row, expected, snapshot, receipt["packet"]) is False:
                    raise CaseFailure("Simulator state", f"{label}: did not restore {expected!r}")
            return True

        self.live.wait("S6 restore", f"{task.task_id}: no delivered restore result", restored)

    def verify_memory(self):
        prefix = f"home_{self.live.home}_{self.plan.plan_id}_"

        def changed():
            memory = self.live.app("S7 memory", f"/v1/households/{self.live.home}/memory", model=Memory)
            remembered = any(change.case_id.startswith(prefix) and change.device_type == "cleaner"
                             for intent in memory.intents for change in intent.changed)
            if not remembered:
                return False
            rationale = self.live.app("S7 memory", f"/v1/episodes/{self.plan.plan_id}/rationale", model=Rationale)
            recorded = {feedback.task_id for observation in rationale.observations
                        for feedback in observation.task_feedback if feedback.user == "changed"
                        and any(c.device_type == "cleaner" and c.property == "job_status" and c.to == "stopped"
                                for c in feedback.changes or [])}
            cards = self.live.cards(self.plan.plan_id, self.since)
            changed_lines = {line.task_id for card in cards for line in card.lines if line.state == "user_changed"}
            return self.stopped <= (recorded & changed_lines)

        self.live.wait("S7 memory", "cleaner stop missing from persisted card or memory after end", changed)


def check_inventory(live: Live, snapshot: dict, expected: set[str], *, small: bool):
    state = live.hub()
    if state.get("server_peer"):
        raise CaseFailure("Setup", "Hub is connected to a fixture Server")
    if {state["household"], snapshot["household_id"]} != {live.home}:
        raise CaseFailure("Setup", "demo.env, Hub, and Simulator household IDs differ")
    world = {d["logical_id"] for d in snapshot["devices"]}
    hub = {d["device"] for d in state["devices"]}
    if hub != expected:
        raise CaseFailure("Setup", f"Hub inventory differs from the selected home: {sorted(hub ^ expected)}")
    # The small installation delegates only its four devices; the Simulator keeps the base house.
    unexpected = (expected - world) if small else (expected ^ world)
    if unexpected:
        raise CaseFailure("Setup", f"Simulator inventory differs from the selected home: {sorted(unexpected)}")


def run_case(live: Live, case: dict, reset: bool, bindings: dict) -> Result:
    result = Result(case["id"])
    try:
        image = CASES / "out" / f"{case['id']}.png"
        if not image.is_file():
            raise CaseFailure("Setup", "generate PNGs with python server/dev/cases/make_orders.py")
        small = case["id"] == "small_home"
        profile = SMALL_HOME if small else DEMO_HOME
        devices = load_yaml(profile.read_text(encoding="utf-8"))["extra_devices"]
        rooms = {d["id"]: d["room"] for d in devices}
        check_inventory(live, live.simulator(), set(rooms), small=small)
        if reset:
            home = live.app("Setup", f"/v1/demo/households/{live.home}/reset", "POST", timeout=live.timeout)
            if home["devices"] != len(rooms):
                raise CaseFailure("Setup", "DEMO_HOME reset inventory differs from the running peers")
            live.operate("/operator/reset")
        if calendar := case.get("calendar"):
            live.seed_calendar(calendar)
        since = (parse_at(live.clock()["now"]) - timedelta(seconds=1)).isoformat()
        snapshot = live.simulator()
        order = live.app("S1 upload", "/v1/orders", "POST", model=OrderAccepted,
                         data={"household_id": live.home, "source_id": f"order-matrix-{uuid4().hex}"},
                         files={"images": (image.name, image.read_bytes(), "image/png")})
        eid = result.episode = order.episode_id
        print(f"  {result.case} uploaded as {eid}", flush=True)
        latest = None

        def judged():
            nonlocal latest
            latest = live.app("S1–S5 episode", f"/v1/episodes/{eid}", model=Episode)
            return latest if latest.status in JUDGED else None

        try:
            episode = live.wait("S1–S5 episode", lambda: CaseFailure(
                "S1–S5 episode", f"judgement timed out; episode is {latest.status}"), judged, timeout=live.timeout)
        except CaseFailure as error:
            try:
                trace = live.trace(eid)
            except CaseFailure:
                raise error from None
            pending = next((name.upper() for name, body in trace.items() if not body), error.stage)
            raise CaseFailure(pending, str(error)) from error
        traces = live.trace(eid)
        result.items = [i.type for i in episode.items]
        if episode.masked_count:
            result.items.append(f"{episode.masked_count} masked")
        s3 = traces.get("s3", {})
        result.intents = [b["intent_id"] for b in s3.get("bundles", [])] or (
            [s3["none_reason"]] if s3.get("none_reason") else [])
        s4, s5 = traces.get("s4", {}), traces.get("s5", {})
        dropped = {d["task_id"]: d["reason"] for d in s5.get("dropped", [])}
        for stage, drops in [("S4", s4.get("dropped", [])), ("S5", s5.get("dropped", []))]:
            result.notes.extend(f"{stage} {d.get('task_id') or d.get('slug') or d.get('item')}: {d['reason']}"
                                for d in drops)
        masked = case["expect"].get("masked_items", 0)
        visible = len(case["items"]) - masked
        if episode.status == "read_failed" or len(episode.items) != visible or episode.masked_count != masked:
            raise CaseFailure("S1 items", traces.get("s1", {}).get("error")
                              or f"expected {visible} visible and {masked} masked item rows, "
                              f"saw {len(episode.items)} visible and {episode.masked_count} masked")
        if traces.get("s2", {}).get("error"):
            raise CaseFailure("S2 context", traces["s2"]["error"])
        s3_error = s3.get("error") or {}
        if s3_error.get("stage") == "s3":
            raise CaseFailure("S3 intent", str(s3_error))
        result.notes.extend(s3_error.get("notes", []))
        if episode.status == "paused_skip":
            raise CaseFailure("S5 plan", "demo home is paused")

        cards = live.cards(eid, since)
        result.cards = len(cards)
        if not result.intents:
            result.intents = list(dict.fromkeys(c.intent_id for c in cards))
        if {c.card_id for c in cards} != set(episode.card_ids):
            raise CaseFailure("S5 cards", "App card feed disagrees with episode card IDs")
        plan = live.plan(eid)
        tasks = plan.tasks if plan else []
        result.actions = [f"{a.device}.{a.cmd}" for t in tasks for a in t.actions]
        if case["id"] == "summer_heat":
            matched = sorted({a.device for task in tasks for a in task.actions
                              if a.device in {"aircon_01", "purifier_01"}})
            result.notes.append(f"Cooling devices in plan: {', '.join(matched) or 'none'}")
        lines = {line.task_id: line for card in cards for line in card.lines}
        held = sorted(tid for tid, line in lines.items() if line.state == "held")
        if held:
            result.notes.append("Held lines: " + ", ".join(held))
        check_drafts(s4.get("drafts", []), dropped, tasks, lines, rooms)
        if s5.get("plan_version") and plan is None:
            raise CaseFailure("S5 plan", "trace shows a published plan missing from the Hub pull")
        check_expectations(case["expect"], cards, tasks, traces)
        if plan:
            live.acknowledged(plan)
            execution = ExecutionCheck(live, plan, snapshot, bindings, since, case["expect"].get("stop_cleaner", False))
            execution.play()
            changes = [f"{row['device']}.{row['cmd']}" for row, _, effect in execution.runs.values() if effect]
            matched = [f"{row['device']}.{row['cmd']}" for row, _, _ in execution.runs.values()
                       if row["acknowledgement"] is None]
            result.notes.append("Simulator journal changes: " + (", ".join(changes) or "none"))
            if matched:
                result.notes.append("Already in requested state: " + ", ".join(matched))
        result.reason = f"Verified {len(result.actions)} plan action(s)"
    except (CaseFailure, OSError, ValidationError) as error:
        result.outcome = "FAIL"
        result.stage = error.stage if isinstance(error, CaseFailure) else "Setup"
        result.reason = str(error)
    return result


SMALL_SETUP = """Run from the repository root after stopping the full-home stack.
(cd server && "${SERVER_VENV:-$PWD/.venv}/bin/python" scripts/demo_home.py --home dev/cases/home-small.yaml --new-key)
DEMO_HOME=dev/cases/home-small.yaml DEMO_HOME_YAML=dev/cases/home-small.yaml server/scripts/demo_live.sh --fresh

Then in another terminal at the repository root.
"${SERVER_VENV:-$PWD/server/.venv}/bin/python" server/scripts/order_cases.py --case small_home --home-small --reset"""


def env_file(path):
    values = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        fields = shlex.split(line, comments=True)
        if fields and fields[0] == "export":
            fields.pop(0)
        for assignment in fields:
            key, sep, value = assignment.partition("=")
            if sep:
                values[key] = value
    return values


def main(argv=None) -> int:
    cases = {c["id"]: c for c in load_yaml((CASES / "cases.yaml").read_text(encoding="utf-8"))}
    parser = argparse.ArgumentParser(description=__doc__, epilog="Use a dedicated live demo home and --reset.")
    parser.add_argument("--case", choices=["all", *cases], default="all")
    parser.add_argument("--reset", action="store_true", help="reset the Server and Simulator before each selected case")
    parser.add_argument("--report", type=Path, help="write the Markdown report here as well as stdout")
    parser.add_argument("--home-small", action="store_true", help="the running stack uses home-small.yaml")
    parser.add_argument("--timeout", type=float, default=240, help="seconds to wait for Server judgement (default 240)")
    parser.add_argument("--peer-timeout", type=float, default=60, help="seconds per clock or peer wait (default 60)")
    args = parser.parse_args(argv)
    if min(args.timeout, args.peer_timeout) <= 0:
        parser.error("timeouts must be positive")
    if args.home_small and args.case not in ("all", "small_home"):
        parser.error("--home-small selects the small_home case")

    results = []
    selected = cases.values() if args.case == "all" else [cases[args.case]]
    live = None
    with httpx.Client(timeout=15, trust_env=False) as client:
        for case in selected:
            small = case["id"] == "small_home"
            if small != args.home_small:
                if small:
                    print(SMALL_SETUP)
                reason = "Start the small-home stack and pass --home-small" if small else "Requires the full-home stack"
                results.append(Result(case["id"], "SKIP", "Setup", reason))
                continue
            if live is None:
                try:
                    bindings = json.loads(INSTALLATION.read_text(encoding="utf-8"))["bindings"]
                    env = env_file(SERVER / "out" / "demo.env")
                    token = (SERVER / "out" / "operator.token").read_text(encoding="utf-8").strip()
                    live = Live(client, env, token, args.timeout, args.peer_timeout)
                except (OSError, KeyError, ValueError) as error:
                    parser.error(f"cannot load live stack settings ({error})")
            print(f"Checking {case['id']} · {case['title']}", flush=True)
            result = run_case(live, case, args.reset, bindings)
            results.append(result)
            print(f"  {result.outcome} {result.stage} · {result.reason}", flush=True)
    output = report(results)
    print(output, end="")
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(output, encoding="utf-8")
    return int(any(r.outcome == "FAIL" for r in results))


if __name__ == "__main__":
    raise SystemExit(main())
