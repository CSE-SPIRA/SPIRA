"""S3 intent judgement (spec §9): T13 T14 T15, ep_9031 decision, bundles limit, unclassified, empty blocks."""

import copy
from pathlib import Path

from sqlalchemy import select

from spira_server.db.engine import session_scope
from spira_server.db.models import Episode, LlmCall
from spira_server.llm import prompts
from spira_server.llm.client import retry_text
from spira_server.pipeline import s2_context, s3_intent
from spira_server.pipeline.s3_intent import build_intent_message, judge_from_context

from .factories import data, fixture
from .s2_helpers import ep9031

EXPECTED = Path(__file__).parent / "expected" / "s3_message_ep_9031.txt"
D = data("s3_ep_9031.json")


def _ctx(**drop):
    ctx = copy.deepcopy(D["context"])
    for key in drop:
        ctx["for_intent"].pop(key, None)
    return ctx


def _record(mock_llm, ctx, items, output, retry_errors=None, retry_output=None):
    user = build_intent_message(ctx, items)
    mock_llm.record("s3", prompts.system("s3"), user, output=output)
    if retry_errors is not None:
        user2 = user + "\n\n" + retry_text(prompts.text("s3_retry.txt"), retry_errors)
        mock_llm.record("s3", prompts.system("s3"), user2, output=retry_output)


def test_t13_message_ep9031():
    assert build_intent_message(D["context"], D["items"]) == EXPECTED.read_text(encoding="utf-8")


def test_t13_c0_and_c1():
    c0 = build_intent_message(_ctx(this_home=1, kb_neighbors=1), D["items"])
    assert "다른 집" not in c0 and "이 집" not in c0
    assert c0.startswith("[이번 주문]") and "[주문 시각]\n10월 15일 (목) 21:00에 공유됨" in c0
    c1 = build_intent_message(_ctx(this_home=1), D["items"])
    assert "[비슷한 다른 집 주문]" in c1 and "[이 집" not in c1 and "[캘린더 일정]" not in c1


def test_empty_blocks_use_status_lines():
    ctx = _ctx()
    home = ctx["for_intent"]["this_home"]
    home.update(household_types=[], unusual_items={"status": "insufficient"}, calendar=[])
    ctx["for_intent"]["kb_neighbors"] = {"similar_count": 3, "note": "비슷한 사례가 거의 없음"}
    msg = build_intent_message(ctx, D["items"])
    assert "[이 집 가구 유형]" not in msg
    assert "[이 집 지난 90일 주문과 비교]\n이 집 주문 기록이 10개 미만이라 비교하지 않음" in msg
    assert "[캘린더 일정]\n14일 안에 행사 태그가 붙은 일정 없음" in msg
    assert "다른 집 주문이 거의 없다 (3건)" in msg
    home["unusual_items"] = {"status": "all_usual"}
    assert "이번 물건은 모두 이 집이 평소 사는 물건이다." in build_intent_message(ctx, D["items"])


def test_ep9031_decision_matches_rationale(mock_llm):
    _record(mock_llm, D["context"], D["items"], D["decision"])
    intent = judge_from_context(D["context"], D["items"])
    want = fixture("ep_9031/rationale.json")["intents"][0]
    [b] = intent["bundles"]
    for key in ("intent_id", "intent_text", "situation", "basis", "calendar_event_id", "calendar_tags"):
        assert b[key] == want[key], key
    assert b["use_window"] == {"start": "2026-10-17T14:00:00+09:00", "end": "2026-10-17T17:00:00+09:00"}
    assert intent["unbundled"] == ["세탁 세제", "로션"] == fixture("ep_9031/rationale.json")["unbundled"]
    assert intent["none_reason"] is None and intent["error"] is None


def _bundle(**kw):
    b = copy.deepcopy(D["decision"]["bundles"][0])
    b.update(kw)
    return b


def test_t14_item_in_two_bundles_then_no_intent(mock_llm, session):
    two = {"bundles": [_bundle(), _bundle(intent_id="home_baking", intent_text="컵케이크를 굽고 꾸미려는 준비",
                                          items=["딸기", "휘핑크림"],
                                          situation={"event": None, "guests": None, "activity": None, "theme": None},
                                          calendar_event_id=None)], "none_reason": None}
    errors = ['물건 "딸기": 묶음 1과 묶음 2에 함께 있다. 물건 하나는 한 묶음에만 넣는다',
              '물건 "휘핑크림": 묶음 1과 묶음 2에 함께 있다. 물건 하나는 한 묶음에만 넣는다']
    _record(mock_llm, D["context"], D["items"], two, retry_errors=errors, retry_output=two)
    intent = judge_from_context(D["context"], D["items"])
    assert (intent["bundles"], intent["none_reason"]) == ([], "format_fail")
    assert intent["unbundled"] == [i["type"] for i in D["items"]]
    assert mock_llm.calls("s3") == 2
    assert session.execute(select(LlmCall.outcome)).scalar_one() == "format_fail"


def test_t14_field_missing_from_text_retried(mock_llm):
    bad = {"bundles": [_bundle(intent_text="손님 여럿이 오는 아이 생일 파티 준비")], "none_reason": None}
    errors = ['묶음 1의 activity "컵케이크 굽고 꾸미기": intent_text에 없다. '
              "채운 상황 칸(event · guests · activity)을 intent_text에 모두 담는다"]
    _record(mock_llm, D["context"], D["items"], bad, retry_errors=errors, retry_output=D["decision"])
    intent = judge_from_context(D["context"], D["items"])
    assert intent["bundles"][0]["situation"]["activity"] == "컵케이크 굽고 꾸미기"
    assert mock_llm.calls("s3") == 2


def test_theme_stays_out_of_the_sentence(mock_llm):
    """R72: the theme is kept in its field only; a sentence without it passes on the first try."""
    good = {"bundles": [_bundle(intent_text="손님 여럿이 오는 아이 생일 파티를 열고 컵케이크를 굽고 꾸미려는 준비")],
            "none_reason": None}
    _record(mock_llm, D["context"], D["items"], good)
    intent = judge_from_context(D["context"], D["items"])
    assert intent["bundles"][0]["situation"]["theme"] == "디즈니 공주"
    assert "디즈니" not in intent["bundles"][0]["intent_text"]
    assert mock_llm.calls("s3") == 1


def test_t15_field_without_basis_is_nulled(mock_llm):
    b = _bundle()
    b["basis"]["guests"] = []
    _record(mock_llm, D["context"], D["items"], {"bundles": [b], "none_reason": None})
    intent = judge_from_context(D["context"], D["items"])
    assert intent["bundles"][0]["situation"]["guests"] is None
    assert intent["error"] == {"notes": ["bundle 1: guests without basis -> null"]}
    assert mock_llm.calls("s3") == 1


def test_no_intent_groceries(mock_llm):
    items = [{"item_id": "it_1", "type": "우유", "qty": 2, "attributes": []},
             {"item_id": "it_2", "type": "바지락", "qty": 1, "attributes": []}]
    ctx = _ctx(kb_neighbors=1)
    ctx["for_intent"]["this_home"]["calendar"] = []
    _record(mock_llm, ctx, items, {"bundles": [], "none_reason": "평소 장보기로 보인다"})
    intent = judge_from_context(ctx, items)
    assert intent == {"bundles": [], "unbundled": ["우유", "바지락"], "none_reason": "평소 장보기로 보인다",
                      "error": None}


def test_three_bundles_keep_two_largest_and_unclassified(mock_llm):
    sit = {"event": None, "guests": None, "activity": None, "theme": None}
    basis = {"intent": ["로션"], "event": [], "guests": [], "activity": [], "theme": []}
    out = {"bundles": [
        _bundle(items=["케이크 토퍼", "고깔모자", "풍선"]),
        {"intent_id": "unclassified", "intent_text": "아기 피부 관리", "items": ["로션"], "situation": sit,
         "basis": basis, "calendar_event_id": None},
        {"intent_id": "home_baking", "intent_text": "홈베이킹",
         "items": ["컵케이크 믹스", "휘핑크림", "딸기", "아이싱 펜"],
         "situation": sit, "basis": {**basis, "intent": ["컵케이크 믹스"]}, "calendar_event_id": None}],
        "none_reason": None}
    _record(mock_llm, D["context"], D["items"], out)
    intent = judge_from_context(D["context"], D["items"])
    assert [b["intent_id"] for b in intent["bundles"]] == ["kid_birthday_party", "home_baking"]
    assert intent["unbundled"] == ["세탁 세제", "로션"]


def test_schema_rejects_unknown_labels_items_and_calendar_ids():
    import pytest
    from pydantic import ValidationError

    from spira_server.kb.lists import get_lists
    from spira_server.pipeline.s3_intent import build_schema

    schema = build_schema([i["type"] for i in D["items"]], ["c1", "c2"], get_lists().intent_ids)
    schema.model_validate(D["decision"])
    for bad in (_bundle(intent_id="birthday"), _bundle(items=["케이크"]), _bundle(calendar_event_id="c9"),
                _bundle(basis={**D["decision"]["bundles"][0]["basis"], "intent": []})):
        with pytest.raises(ValidationError):
            schema.model_validate({"bundles": [bad], "none_reason": None})
    no_cal = build_schema(["딸기"], [], get_lists().intent_ids)
    with pytest.raises(ValidationError):
        no_cal.model_validate({"bundles": [_bundle(items=["딸기"], basis={"intent": ["딸기"]})], "none_reason": None})


def test_run_stores_intent(mock_llm):
    ep = ep9031()
    s2_context.run(ep)
    with session_scope() as s:
        ctx = s.get(Episode, ep).context
    with session_scope() as s:
        items = s3_intent.item_dicts(s2_context.item_types(s, ep))
    _record(mock_llm, ctx, items, D["decision"])
    s3_intent.run(ep)
    with session_scope() as s:
        e = s.get(Episode, ep)
        assert e.intent["bundles"][0]["intent_id"] == "kid_birthday_party"
        assert e.stage == "s2"


def test_key_word_and_in_text_ignore_list_marks():
    """Dry run A 01b (11-21): theme "하츄핑, 공주, 핑크" written as "하츄핑·공주·핑크 테마" was retried."""
    from spira_server.pipeline.s3_intent import in_text, key_word

    assert key_word("하츄핑, 공주, 핑크") == "하츄핑"
    assert key_word("컵케이크 굽고 꾸미기") == "컵케이크"
    assert key_word("생일") == "생일"
    assert in_text("하츄핑, 공주, 핑크", "하츄핑·공주·핑크 테마의 생일 파티")
    assert in_text("하츄핑, 공주, 핑크", "하츄핑/공주/핑크 테마")
    assert in_text("디즈니 공주", "디즈니 공주 테마로 손님 여럿이 오는 생일")
    assert not in_text("하츄핑, 공주, 핑크", "공룡 테마의 생일 파티")


C2_ERROR = ('묶음 1의 일정 c2(가족 모임)는 이 의도(아이 생일 파티)와 맞는 행사가 아니다 (맞는 태그: 생일). '
            "물건이 가리키는 행사의 일정이 없으면 calendar_event_id는 null로 둔다")


def test_r44_wrong_calendar_is_retried_once(mock_llm):
    """Dry run A 02 (11-21): birthday items linked to the family-gathering event c2."""
    wrong = {"bundles": [_bundle(calendar_event_id="c2")], "none_reason": None}
    _record(mock_llm, D["context"], D["items"], wrong, retry_errors=[C2_ERROR], retry_output=D["decision"])
    intent = judge_from_context(D["context"], D["items"])
    assert intent["bundles"][0]["calendar_event_id"] == "c1"
    assert mock_llm.calls("s3") == 2


def test_r44_wrong_calendar_twice_is_unlinked_not_failed(mock_llm):
    wrong = {"bundles": [_bundle(calendar_event_id="c2")], "none_reason": None}
    _record(mock_llm, D["context"], D["items"], wrong, retry_errors=[C2_ERROR], retry_output=wrong)
    intent = judge_from_context(D["context"], D["items"])
    [b] = intent["bundles"]
    assert b["intent_id"] == "kid_birthday_party"
    assert (b["calendar_event_id"], b["calendar_tags"], b["use_window"]) == (None, [], None)
    assert intent["error"] == {"notes": ["bundle 1: calendar c2 does not match kid_birthday_party -> unlinked"]}
    assert mock_llm.calls("s3") == 2


def test_r44_intents_without_related_tags_may_link_any_event(mock_llm):
    baking = _bundle(intent_id="home_baking", intent_text="컵케이크를 굽고 꾸미려는 준비", calendar_event_id="c2",
                     situation={"event": None, "guests": None, "activity": "컵케이크 굽고 꾸미기", "theme": None})
    _record(mock_llm, D["context"], D["items"], {"bundles": [baking], "none_reason": None})
    intent = judge_from_context(D["context"], D["items"])
    assert intent["bundles"][0]["calendar_event_id"] == "c2"
    assert mock_llm.calls("s3") == 1


def test_r67_use_window_keeps_the_end_day():
    from datetime import date

    from spira_server.pipeline.s3_intent import end_text, use_window

    trip = {"days_after": 5, "day": "토", "start": "09:00", "end": "18:00", "end_days_after": 7, "end_day": "월"}
    assert use_window(date(2026, 11, 21), trip) == {"start": "2026-11-26T09:00:00+09:00",
                                                    "end": "2026-11-28T18:00:00+09:00"}
    assert end_text(trip) == "월 18:00 (7일 뒤)"
    same_day = {"days_after": 2, "day": "토", "start": "14:00", "end": "17:00", "end_days_after": 2, "end_day": "토"}
    assert end_text(same_day) == "17:00"
    old = {"days_after": 1, "day": "토", "start": "22:00", "end": "02:00"}
    assert use_window(date(2026, 11, 21), old)["end"] == "2026-11-23T02:00:00+09:00"


def test_r68_household_requirement_check():
    from types import SimpleNamespace

    from spira_server.pipeline.s3_intent import format_check, household_error, household_mismatch

    couple = ["2인", "부부·커플", "직장인"]
    assert household_mismatch("kid_birthday_party", couple)
    assert not household_mismatch("kid_birthday_party", ["3~4인", "부부·커플", "초등 자녀"])
    assert not household_mismatch("adult_birthday", couple)
    assert not household_mismatch("kid_birthday_party", [])
    assert "초등 자녀" in household_error(1, "kid_birthday_party", couple)

    def bundle(intent_id):
        situation = SimpleNamespace(event=None, guests=None, activity=None, theme=None)
        return SimpleNamespace(intent_id=intent_id, items=["케이크"], calendar_event_id=None,
                               situation=situation, intent_text="생일 준비")

    decision = SimpleNamespace(bundles=[bundle("kid_birthday_party")], none_reason=None)
    assert any("가구 유형" in e for e in format_check(decision, household=couple))
    assert not format_check(decision)
