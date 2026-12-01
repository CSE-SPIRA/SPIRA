"""Pipeline after S1 (spec §2.4): S2 -> S3 -> S4 -> S5, each stage committing its result and `episodes.stage`.

    after_s1(episode_id)   S1 stored items for an episode that was not judged yet
    resume()               on start: finish every episode whose stage is s1 or s2 (no unread images left)

LLM and KB calls run outside any lock; S5 re-reads the household under its lock before confirming.
"""

from __future__ import annotations

import logging

from sqlalchemy import select

from .. import clock
from ..db.engine import lock_household, session_scope
from ..db.models import Card, CardLine, Episode, EpisodeImage, Task, Window
from . import s2_calendar, s2_context, s3_intent, s4_tasks, s5_plan

log = logging.getLogger(__name__)


def after_s1(episode_id: str) -> None:
    run_from_s2(episode_id)


def run_from_s2(episode_id: str, *, situation_only: bool = False) -> None:
    if not s2_context.run(episode_id):
        return
    s3_intent.run(episode_id)
    drafts = s4_tasks.generate(episode_id)
    if situation_only:                       # held re-run: the first run's item tasks and notices stay as they are
        drafts.drafts = [d for d in drafts.drafts if d.source == "situation"]
    s4_tasks.store_result(episode_id, drafts)
    s5_plan.finalize(episode_id, drafts)


def resume() -> list[str]:
    """Episodes left mid-pipeline by a restart: stage s1/s2, still reading, no unread images (spec §2.3)."""
    with session_scope() as s:
        rows = s.execute(select(Episode.id).where(Episode.stage.in_(("s1", "s2")), Episode.status == "reading",
                                                  Episode.judged.is_(False))).scalars().all()
        waiting = set(s.execute(select(EpisodeImage.episode_id).where(EpisodeImage.read.is_(False))).scalars())
    todo = [e for e in rows if e not in waiting]
    for episode_id in todo:
        try:
            run_from_s2(episode_id)
        except Exception:  # noqa: BLE001 - one bad episode must not stop the others
            log.exception("resume failed for %s", episode_id)
    return todo


def rerun_held(household_id: str) -> list[str]:
    """Interim §14 (calendar re-run, held only): after new calendar tags, re-judge episodes whose tasks are all held.

    Held tasks were never sent to the hub, so they are cancelled, their card and window archived, and the
    episode runs again from S2. A new card (notify) replaces the held one when the calendar now gives a time.
    """
    with session_scope() as s:
        lock_household(s, household_id)
        now = clock.now()
        held = s.execute(select(Episode).where(Episode.household_id == household_id, Episode.status == "held")
                         .with_for_update()).scalars().all()
        todo = []
        for ep in held:
            tasks = s.execute(select(Task).where(Task.episode_id == ep.id)).scalars().all()
            if any(t.status == "live" and t.source == "situation" for t in tasks):
                continue
            for t in tasks:
                if t.status == "held":
                    t.status, t.drop_reason = "cancelled", "rerun"
            for card in s.execute(select(Card).where(Card.episode_id == ep.id, Card.archived.is_(False))).scalars():
                card.archived, card.notify, card.updated_at = True, False, now
                for line in s.execute(select(CardLine).where(CardLine.card_id == card.id)).scalars():
                    line.state = "cancelled"
            for w in s.execute(select(Window).where(Window.episode_id == ep.id, Window.status == "pending")).scalars():
                w.status, w.memory, w.end_at, w.end_reason = "closed", "ineligible", now, "rerun"
            ep.status, ep.judged, ep.stage = "reading", False, "s1"
            todo.append(ep.id)
    for episode_id in todo:
        try:
            run_from_s2(episode_id, situation_only=True)
        except Exception:  # noqa: BLE001 - one bad episode must not stop the others
            log.exception("held re-run failed for %s", episode_id)
    return todo


s2_calendar.after_tagging.append(rerun_held)
