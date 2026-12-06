"""Seed a home for dry runs and demo resets (`server/dev/home.example.yaml`).

Writes the household, device list, calendar and past orders into the server DB. Demo resets can keep an App calendar;
the preset calendar is tagged by the server LLM like a real PUT.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from pathlib import Path

from sqlalchemy import delete, select, update

from .. import clock
from ..api.auth import new_hub_key
from ..config import load_yaml
from ..db.engine import lock_household, session_scope
from ..db.models import (
    CalendarEvent,
    CalendarRevision,
    Case,
    DeviceList,
    Episode,
    EpisodeSource,
    Household,
    OrderItem,
    Task,
)
from ..kb.household import check_types
from ..pipeline.s2_calendar import CalendarInput, receive_calendar, tag_events

RELATIVE = re.compile(r"^\+(\d+)d (\d{1,2}):(\d{2})$")


class HomeError(ValueError):
    pass


@dataclass
class Home:
    household_id: str
    household_types: list[str]
    devices: dict
    calendar: list[CalendarInput]
    past_orders: list[dict]


def when(value: str, now: datetime) -> str:
    """'+2d 14:00' -> ISO on (today + 2 days) 14:00 Asia/Seoul; an ISO string is kept."""
    m = RELATIVE.match(value.strip())
    if not m:
        return clock.iso(clock.parse(value))
    day: date = now.astimezone(clock.KST).date() + timedelta(days=int(m.group(1)))
    return clock.iso(datetime.combine(day, time(int(m.group(2)), int(m.group(3))), tzinfo=clock.KST))


def load_home(path: Path, now: datetime) -> Home:
    raw = load_yaml(path.read_text(encoding="utf-8"))
    hid = raw["household_id"]
    if not re.match(r"^h_[0-9a-z]+$", hid):
        raise HomeError(f"household_id {hid!r}: use h_ + lowercase letters/digits")
    types = list(raw.get("household_types") or [])
    problem = check_types(types)
    if problem:
        raise HomeError(f"household_types {types}: {problem} (kb/household_types.json rules)")
    devices: list[dict] = []
    base = raw.get("devices_from")
    if base:
        devices += json.loads((path.parent / base).read_text(encoding="utf-8"))["devices"]
    devices += raw.get("extra_devices") or []
    ids = [d["id"] for d in devices]
    if len(set(ids)) != len(ids):
        raise HomeError(f"device ids repeat: {ids}")
    missing_room = [d["id"] for d in devices if not d.get("room")]
    if missing_room:
        raise HomeError(f"devices without a room: {missing_room} (room-specific tasks would be dropped)")
    body = {"household_id": hid, "revision": int(raw.get("devices_revision", 1)), "devices": devices}
    calendar = [CalendarInput(str(e["id"]), e["title"], when(e["start"], now), when(e["end"], now))
                for e in raw.get("calendar") or []]
    return Home(hid, types, body, calendar, list(raw.get("past_orders") or []))


def replay_archive(household_id: str) -> str:
    """The household that keeps a demo household's replays (spec §12.5): never reset, never pulled by a hub."""
    return f"{household_id}replay"


def park_replays(household_id: str) -> list[str]:
    """Move the episodes kept for replay out of the household before a reset: into its replay archive, with every
    task that could still run cancelled. Their items, context, intent, S4 result, cards and stage times stay, so the
    trace replays them; the live household no longer sees them (history, merge, hub plans, cards)."""
    archive = replay_archive(household_id)
    with session_scope() as s:
        kept = s.execute(select(Episode).where(Episode.household_id == household_id,
                                               Episode.replay_kept.is_(True))).scalars().all()
        if not kept:
            return []
        if s.get(Household, archive) is None:
            s.add(Household(id=archive, household_types=[], paused=True, hub_key_hash=new_hub_key()[1]))
            s.flush()
        ids = [e.id for e in kept]
        s.execute(update(Task).where(Task.episode_id.in_(ids), Task.status.in_(("live", "held")))
                  .values(status="cancelled"))
        s.execute(delete(EpisodeSource).where(EpisodeSource.episode_id.in_(ids)))
        for e in kept:
            e.household_id = archive
        return ids


def existing_hub_key_hash(household_id: str) -> str | None:
    with session_scope() as s:
        row = s.get(Household, household_id)
        return row.hub_key_hash if row else None


def seed(home: Home, now: datetime, hub_key_hash: str | None = None, *, keep_app_calendar: bool = False) -> dict:
    """Returns what was written (for the run log). `hub_key_hash`: keep a key the caller made or the household's
    current one (the demo hub uses it); default a random key nobody knows (dry runs have no hub).
    `keep_app_calendar`: preserve the stored calendar when it contains an id outside the preset."""
    calendar = CalendarEvent.__table__
    app_events = []
    app_revision = None
    with session_scope() as s:
        remove_household = not keep_app_calendar or lock_household(s, home.household_id) is not None
        if keep_app_calendar and remove_household:
            stored = s.execute(select(calendar).where(calendar.c.household_id == home.household_id)).mappings().all()
            preset_ids = {e.id for e in home.calendar}
            if any(e["id"] not in preset_ids for e in stored):
                app_events = stored
                app_revision = s.scalar(select(CalendarRevision.revision)
                                        .where(CalendarRevision.household_id == home.household_id))
        s.execute(delete(Case).where(Case.household_id == home.household_id))
        if remove_household:
            s.execute(delete(Household).where(Household.id == home.household_id))  # cascades to episodes, calendar, ...
        s.add(Household(id=home.household_id, household_types=home.household_types, paused=False,
                        hub_key_hash=hub_key_hash or new_hub_key()[1]))
        s.flush()
        s.add(DeviceList(household_id=home.household_id, revision=home.devices["revision"], body=home.devices))
        for n, order in enumerate(home.past_orders):
            at = now - timedelta(days=int(order["days_ago"]))
            eid = f"ep_{home.household_id[2:]}p{n}"
            s.add(Episode(id=eid, household_id=home.household_id, status="closed", shared_at=at, received_at=at,
                          source_ids=[], judged=True, stage="done", plan_version=0, closed_at=at,
                          next_item_n=len(order["items"]) + 1, next_task_n=1, next_card_ordinal=1,
                          rerun_pending=False))
            s.flush()
            for k, item in enumerate(order["items"], start=1):
                s.add(OrderItem(episode_id=eid, id=f"it_{k}", name=item.get("name") or item["type"],
                                type=item["type"], grp=item.get("group"), label=item.get("label", "clue"),
                                qty=item.get("qty"), attributes=item.get("attributes") or [], masked=False))
        if app_events:
            s.execute(calendar.insert(), [dict(e) for e in app_events])
            if app_revision is not None:
                s.add(CalendarRevision(household_id=home.household_id, revision=app_revision))
    tagged = all(e["tagged"] for e in app_events) if app_events else False
    if not app_events and home.calendar:
        accepted = receive_calendar(home.household_id, home.calendar)
        tagged = tag_events(accepted)
    written = {"household_id": home.household_id, "devices": len(home.devices["devices"]),
               "calendar": len(app_events) if app_events else len(home.calendar),
               "calendar_tagged": tagged, "past_orders": len(home.past_orders)}
    if keep_app_calendar:
        written["calendar_source"] = "app" if app_events else "demo_home"
    return written
