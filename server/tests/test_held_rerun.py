"""Interim §14: a calendar change re-judges episodes whose tasks are all held (R74)."""

from sqlalchemy import select

from spira_server.db.engine import session_scope
from spira_server.db.models import Card, CardLine, Episode, Task, Window
from spira_server.pipeline import runner, s2_calendar, s5_plan

from . import s5_helpers as h
from .s4_helpers import JUDGED, ep9031, output


def test_hook_registered():
    assert runner.rerun_held in s2_calendar.after_tagging


def test_held_episode_cleared_and_rerun(mock_llm, monkeypatch):
    ep = h.ep9120()
    s4 = h.s4_for(mock_llm, ep, h.OUT_9120, h.JUDGED_9120)
    assert s5_plan.finalize(ep, s4, now=h.JUDGED_9120).status == "held"
    ran: list[str] = []
    monkeypatch.setattr(runner, "run_from_s2", lambda e, **kw: ran.append((e, kw)))
    assert runner.rerun_held("h_051") == [ep] and ran == [(ep, {"situation_only": True})]
    with session_scope() as s:
        e = s.get(Episode, ep)
        assert (e.status, e.judged, e.stage) == ("reading", False, "s1")
        tasks = s.execute(select(Task).where(Task.episode_id == ep)).scalars().all()
        assert all(t.status != "held" for t in tasks)
        assert {t.status for t in tasks if t.source == "situation"} == {"cancelled"}
        card = s.execute(select(Card).where(Card.episode_id == ep)).scalar_one()
        assert card.archived and not card.notify
        assert {ln.state for ln in s.execute(select(CardLine).where(CardLine.card_id == card.id)).scalars()} == {
            "cancelled"}
        w = s.execute(select(Window).where(Window.episode_id == ep)).scalar_one()
        assert (w.status, w.memory, w.end_reason) == ("closed", "ineligible", "rerun")


def test_notified_episode_left_alone(mock_llm, monkeypatch):
    ep = ep9031()
    s4 = h.s4_for(mock_llm, ep, output(), JUDGED)
    assert s5_plan.finalize(ep, s4, now=JUDGED).status == "notified"
    monkeypatch.setattr(runner, "run_from_s2", lambda e, **kw: (_ for _ in ()).throw(AssertionError(e)))
    with session_scope() as s:
        hid = s.get(Episode, ep).household_id
    assert runner.rerun_held(hid) == []
