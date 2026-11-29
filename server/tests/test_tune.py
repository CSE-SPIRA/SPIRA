"""scripts/tune.py grid cell on fake KB cases (no DB, no LLM)."""

import importlib.util
import sys

from spira_server.config import get_config
from spira_server.kb.lists import get_lists
from spira_server.kb.search import KbCase
from spira_server.paths import SERVER_DIR

spec = importlib.util.spec_from_file_location("tune", SERVER_DIR / "scripts" / "tune.py")
tune = importlib.util.module_from_spec(spec)
sys.modules["tune"] = tune
spec.loader.exec_module(tune)


def _case(cid, intent, sim, tags=(), types=None):
    return KbCase(case_id=cid, items=["x"], intent_id=intent, intent_text=None, situation={},
                  when={"calendar_tags": list(tags)}, household={"types": types}, sim=sim)


ORDER = {"test_id": "T", "answer": {"intent_id": "kid_birthday_party"},
         "home_context": {"household_types": ["3~4인", "부부·커플", "초등 자녀"], "calendar": [{"tags": ["생일"]}]}}
BASE = {"kid_birthday_party": 10, "adult_birthday": 10, "none": 80}


def _cases():
    return ([_case(f"k{i}", "kid_birthday_party", 0.80 - i * 0.01, ("생일",)) for i in range(6)]
            + [_case(f"a{i}", "adult_birthday", 0.79 - i * 0.01) for i in range(3)]
            + [_case(f"n{i}", "none", 0.75 - i * 0.01) for i in range(4)])


def test_cell_ranks_answer_by_lift_and_counts_bonus():
    cfg = get_config()
    n = tune.numbers_with(cfg.numbers, min_similar=5, w_cal=0.05, w_house=0.03)
    r = tune.cell(_cases(), ORDER, ["x"], n, get_lists(), BASE, 0.70, True)
    assert r["above"] == 13 and not r["few"] and r["used"] == 13
    assert r["top"] == "kid_birthday_party" and r["answer_rank"] == 1
    assert r["cal_bonus"] == 6 and r["house_bonus"] == 6


def test_cell_few_when_below_min_similar():
    cfg = get_config()
    n = tune.numbers_with(cfg.numbers, min_similar=10)
    r = tune.cell(_cases(), ORDER, ["x"], n, get_lists(), BASE, 0.78, False)
    assert r["above"] == 3 and r["few"] and r["top"] is None and r["answer_rank"] is None


def test_summary_counts_hits():
    rows = ["T\t의도 명확\tkid_birthday_party\tC1\t0.7\t5\t0.0\t0.0\t13\tFalse\t13\tkid_birthday_party\t6\t2.3\t1\t0\t0",
            "U\t의도 없음\tnone\tC1\t0.7\t5\t0.0\t0.0\t60\tFalse\t50\tadult_birthday\t2\t1.1\tNone\t0\t0"]
    s = tune.summary(rows)
    assert "C1\t0.7\t5\t0.0\t0.0\t1/1\t0\t0\t1\t1.1" in s
