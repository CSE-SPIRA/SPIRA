"""Tuning tools for the KB RAG evaluation (eval/tuning, evaluation plan "준비. 튜닝").

    cd server
    python scripts/tune.py s1                 images/TUNE-*.png -> S1 once -> eval/tuning/s1_out.json
    python scripts/tune.py sweep              s1_out.json -> one KB search per order -> grid -> eval/tuning/out/
    python scripts/tune.py report             s1_out.json -> KB block per order (C1, C2) -> eval/tuning/out/report.html
    python scripts/tune.py run --label r1     S2 -> S3 (C1, C2) -> S4 (C2) per order -> eval/tuning/out/r1/
    python scripts/tune.py run --label r2a --only TUNE-07,TUNE-04   only these orders
    python scripts/tune.py rescore --label r0 re-check out/r0/results.json against the current answers (no LLM)
    python scripts/tune.py trial --label terra   S3 only, C0 / C1 / C1 with another order's KB block -> out/terra/trial.html
    python scripts/tune.py kbcheck --orders eval/main/orders.json --s1 eval/main/s1_out.json --out eval/main/out   KB block per order, no LLM
    python scripts/tune.py main --orders eval/main/orders.json --s1 eval/main/s1_out.json --out eval/main/out --label main [--only M-C01,…]
                              S3 only, C0 / C1 / C1-shuffled, split orders run twice more (majority), resumable
    python scripts/tune.py grade --out eval/main/out --label main    Sonnet (.env) scores C0 / C1 blind and shuffled -> grades.json, human20.html
    python scripts/tune.py agree --out eval/main/out --label main --human eval/main/out/main/human20.json

run seeds one fake household per order in the local server DB (DATABASE_URL), with the order's home devices and
its calendar tags written directly, then calls the real LLM for S3 twice and S4 once.

s1 calls the real LLM (server/.env) and is run once; the result is kept so every later run reads the same items.
sweep calls no LLM: it embeds each order (BGE-M3), searches the KB once (KB_VERSION in .env) and recomputes the
kb_neighbors block for every sim_floor x min_similar x w_cal x w_house cell.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

SERVER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVER))

TUNING = SERVER / "eval" / "tuning"
FLOORS = [round(0.60 + 0.02 * i, 2) for i in range(11)]
MIN_SIMILAR = [3, 5, 8, 10]
W_CAL = [0.0, 0.03, 0.05, 0.08]
W_HOUSE = [0.0, 0.02, 0.03, 0.05]


def load_orders(path: Path) -> list[dict]:
    return json.loads(path.read_text(encoding="utf-8"))["orders"]


def run_s1(orders_path: Path, images: Path, out: Path) -> int:
    from spira_server.config import get_config
    from spira_server.pipeline import s1_extract

    cfg = get_config()
    result, failed = {}, []
    for o in load_orders(orders_path):
        png = images / f"{o['test_id']}.png"
        rows, _ = s1_extract._read(o["test_id"], [png.read_bytes()], cfg)
        if not rows:
            failed.append(o["test_id"])
        result[o["test_id"]] = [{k: r.get(k) for k in ("name", "type", "grp", "qty", "attributes", "label", "masked")}
                                for r in rows]
        print(o["test_id"], len(rows), "items")
    out.write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
    print("wrote", out, "failed:", failed or "none")
    return 1 if failed else 0


def numbers_with(base, **over):
    from spira_server.config import Numbers

    return Numbers({**base.as_dict(), **over})


def lift_rows(block: dict) -> list[tuple[str, int, float]]:
    rows = []
    for r in block.get("intent_counts") or []:
        if r["intent_id"] == "none" or not r.get("base_share"):
            continue
        rows.append((r["intent_id"], r["n"], r["share"] / r["base_share"]))
    return sorted(rows, key=lambda x: (-x[2], -x[1], x[0]))


def cell(cases, order: dict, types: list[str], n, lists, base: dict, floor: float, home: bool) -> dict:
    from spira_server.pipeline.s2_context import context_bonus, summarize_neighbors

    hc = order["home_context"]
    calendar = [{"tags": e["tags"]} for e in hc["calendar"]] if home else []
    house = hc["household_types"] if home else []
    block, used = summarize_neighbors(cases, types, calendar, house, home=home, n=n, lists=lists,
                                      sim_floor=floor, max_use=n.max_use, base=base)
    above = sum(1 for c in cases if c.sim > floor)
    lifts = lift_rows(block)
    top = lifts[0] if lifts else (None, 0, 0.0)
    answer = order["answer"]["intent_id"]
    rank = next((k + 1 for k, r in enumerate(lifts) if r[0] == answer), None)
    cal_tags = {t for e in calendar for t in e["tags"]}
    kept = set(used)
    bonus = [context_bonus(c, cal_tags, set(house), home, n) for c in cases if c.case_id in kept]
    return {"above": above, "few": bool(block.get("note")), "used": len(kept), "top": top[0], "top_n": top[1],
            "top_lift": round(top[2], 2), "answer_rank": rank,
            "cal_bonus": sum(1 for b in bonus if b[0]), "house_bonus": sum(1 for b in bonus if b[1])}


def run_sweep(orders_path: Path, s1_path: Path, out_dir: Path) -> int:
    from spira_server.config import get_config
    from spira_server.db.engine import kb_engine
    from spira_server.kb import embedding
    from spira_server.kb.lists import get_lists
    from spira_server.kb.search import base_counts, search
    from spira_server.settings import get_settings

    settings, cfg, lists = get_settings(), get_config(), get_lists()
    s1 = json.loads(s1_path.read_text(encoding="utf-8"))
    base = base_counts(kb_engine(), kb_version_number=settings.kb_version_number, sample=settings.kb_sample)
    out_dir.mkdir(parents=True, exist_ok=True)
    header = ["test_id", "type", "answer", "home", "floor", "min_similar", "w_cal", "w_house", "above", "few", "used",
              "top", "top_n", "top_lift", "answer_rank", "cal_bonus", "house_bonus"]
    lines, gaps = ["\t".join(header)], []
    for o in load_orders(orders_path):
        types = list(dict.fromkeys(r["type"] for r in s1[o["test_id"]] if not r["masked"] and r["type"]))
        cases = search(kb_engine(), embedding.embed_basket(types), kb_version_number=settings.kb_version_number,
                       sample=settings.kb_sample, limit=cfg.numbers.search_limit)
        sims = sorted((c.sim for c in cases), reverse=True)
        gaps.append((o["test_id"], sims[49] if len(sims) >= 50 else None, sims[-1] if sims else None))
        for floor in FLOORS:
            for m in MIN_SIMILAR:
                for home, grid in ((False, [(0.0, 0.0)]), (True, [(a, b) for a in W_CAL for b in W_HOUSE])):
                    for wc, wh in grid:
                        n = numbers_with(cfg.numbers, min_similar=m, w_cal=wc, w_house=wh)
                        r = cell(cases, o, types, n, lists, base, floor, home)
                        lines.append("\t".join(str(x) for x in [
                            o["test_id"], o["type"], o["answer"]["intent_id"], "C2" if home else "C1", floor, m, wc,
                            wh, r["above"], r["few"], r["used"], r["top"], r["top_n"], r["top_lift"],
                            r["answer_rank"], r["cal_bonus"], r["house_bonus"]]))
        print(o["test_id"], len(types), "types,", len(cases), "cases")
    (out_dir / "sweep.tsv").write_text("\n".join(lines) + "\n", encoding="utf-8")
    (out_dir / "gaps.tsv").write_text("test_id\tsim_50\tsim_200\n" + "\n".join(
        f"{t}\t{a if a is None else round(a, 4)}\t{b if b is None else round(b, 4)}" for t, a, b in gaps) + "\n",
        encoding="utf-8")
    (out_dir / "summary.txt").write_text(summary(lines[1:]), encoding="utf-8")
    print("wrote", out_dir)
    return 0


def summary(rows: list[str]) -> str:
    from collections import defaultdict

    agg = defaultdict(lambda: {"hit": 0, "intent": 0, "few": 0, "full": 0, "none_lift": [], "zero": 0})
    for line in rows:
        t, typ, ans, home, floor, m, wc, wh, above, few, used, top, top_n, top_lift, rank, cb, hb = line.split("\t")
        a = agg[(home, floor, m, wc, wh)]
        a["few"] += few == "True"
        a["full"] += int(above) >= 50
        a["zero"] += int(above) == 0
        if ans == "none":
            a["none_lift"].append(float(top_lift))
        else:
            a["intent"] += 1
            a["hit"] += rank == "1"
    out = ["cond\tfloor\tmin\tw_cal\tw_house\thit@1\tfew\tzero\tabove>=50\tnone_max_lift"]
    for (home, floor, m, wc, wh), a in sorted(agg.items()):
        nl = max(a["none_lift"]) if a["none_lift"] else 0
        out.append(f"{home}\t{floor}\t{m}\t{wc}\t{wh}\t{a['hit']}/{a['intent']}\t{a['few']}\t{a['zero']}\t{a['full']}\t{nl}")
    return "\n".join(out) + "\n"


def block_table(block: dict, answer: str, lists) -> str:
    import html

    if block.get("note"):
        return f"<p class='few'>비슷한 사례가 거의 없음 ({block.get('similar_count', 0)}건) → S3에 KB를 넘기지 않음</p>"
    rows = []
    for r in block.get("intent_counts") or []:
        lift = r["share"] / r["base_share"] if r.get("base_share") else 0
        cls = " class='ans'" if r["intent_id"] == answer else ""
        rows.append(f"<tr{cls}><td>{html.escape(r['name'])}</td><td>{r['n']}</td><td>{r['share']:.0%}</td>"
                    f"<td>{r['base_share']:.1%}</td><td>{lift:.1f}</td></tr>")
    ex = "".join(f"<li>{html.escape(lists.intent_name(e['intent_id']))}: {html.escape(', '.join(e['items']))}</li>"
                 for e in block.get("examples") or [])
    return (f"<p>쓰인 사례 {block['similar_count']}건</p><table><tr><th>의도</th><th>건수</th><th>이번</th><th>평소</th>"
            f"<th>배율</th></tr>{''.join(rows)}</table><p class='sub'>대표 사례</p><ul>{ex}</ul>")


def run_report(orders_path: Path, s1_path: Path, out_dir: Path) -> int:
    import html

    from spira_server.config import get_config
    from spira_server.db.engine import kb_engine
    from spira_server.kb import embedding
    from spira_server.kb.lists import get_lists
    from spira_server.kb.search import base_counts, search
    from spira_server.pipeline.s2_context import summarize_neighbors
    from spira_server.settings import get_settings

    settings, cfg, lists = get_settings(), get_config(), get_lists()
    n = cfg.numbers
    s1 = json.loads(s1_path.read_text(encoding="utf-8"))
    base = base_counts(kb_engine(), kb_version_number=settings.kb_version_number, sample=settings.kb_sample)
    parts = []
    for o in load_orders(orders_path):
        types = list(dict.fromkeys(r["type"] for r in s1[o["test_id"]] if not r["masked"] and r["type"]))
        cases = search(kb_engine(), embedding.embed_basket(types), kb_version_number=settings.kb_version_number,
                       sample=settings.kb_sample, limit=n.search_limit)
        hc, ans = o["home_context"], o["answer"]["intent_id"]
        cal = [{"tags": e["tags"]} for e in hc["calendar"]]
        c1, _ = summarize_neighbors(cases, types, [], [], home=False, n=n, lists=lists, sim_floor=n.sim_floor,
                                    max_use=n.max_use, base=base)
        c2, _ = summarize_neighbors(cases, types, cal, hc["household_types"], home=True, n=n, lists=lists,
                                    sim_floor=n.sim_floor, max_use=n.max_use, base=base)
        above = sum(1 for c in cases if c.sim > n.sim_floor)
        cal_text = ", ".join(f"{e['start']}~{e['end']} {'/'.join(e['tags'])}" for e in hc["calendar"]) or "없음"
        parts.append(
            f"<section><h2>{o['test_id']} · {html.escape(o['type'])} · 정답 <b>{html.escape(lists.intent_name(ans))}</b></h2>"
            f"<p class='sub'>{html.escape(o['answer']['core'])}</p>"
            f"<p>S1 종류: {html.escape(' · '.join(types))}</p>"
            f"<p>가구: {html.escape(', '.join(hc['household_types']))} · 캘린더: {html.escape(cal_text)} · "
            f"기준 {n.sim_floor} 초과 {above}건 (검색 {len(cases)})</p>"
            f"<div class='two'><div><h3>C1 (KB만)</h3>{block_table(c1, ans, lists)}</div>"
            f"<div><h3>C2 (KB + 가산점)</h3>{block_table(c2, ans, lists)}</div></div></section>")
        print(o["test_id"])
    style = ("body{font-family:sans-serif;max-width:1100px;margin:24px auto;color:#111}section{border-top:1px solid #ccc;"
             "padding:12px 0}h2{font-size:17px;margin:4px 0}h3{font-size:14px;margin:6px 0}.sub{color:#666;margin:2px 0}"
             "table{border-collapse:collapse;font-size:13px}td,th{border:1px solid #ddd;padding:3px 8px;text-align:right}"
             "td:first-child,th:first-child{text-align:left}tr.ans{font-weight:bold;background:#eee}"
             ".two{display:flex;gap:32px}.two>div{flex:1}ul{font-size:12px;color:#444}.few{color:#a00}")
    head = (f"<p>KB {settings.kb_version} · 기준 유사도 {n.sim_floor} · 최소 {n.min_similar} · 사용 {n.max_use} · "
            f"가산점 캘린더 {n.w_cal} / 가구 {n.w_house} · 배율 = 이번 ÷ 평소 · 굵은 줄 = 정답</p>")
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "report.html").write_text(f"<!DOCTYPE html><meta charset='utf-8'><title>튜닝 KB 결과</title>"
                                         f"<style>{style}</style><h1>튜닝 주문 KB 결과</h1>{head}{''.join(parts)}",
                                         encoding="utf-8")
    print("wrote", out_dir / "report.html")
    return 0


SITUATION = ("event", "guests", "activity", "theme")


def home_devices(name: str) -> list[dict]:
    from spira_server.config import load_yaml
    from spira_server.paths import REPO_ROOT

    basic = json.loads((REPO_ROOT / "contracts" / "fixtures" / "ep_9031" / "devices.json").read_text(encoding="utf-8"))
    if name == "demo":
        return list(load_yaml((SERVER / "dev" / "home.demo.yaml").read_text(encoding="utf-8"))["extra_devices"])
    if name == "basic":
        return list(basic["devices"])
    return [d for d in basic["devices"] if d["id"] in {"light_01", "fridge_01", "plug_kettle"}]


def seed_order(o: dict, rows: list[dict], k: int, prefix: str = "tune") -> tuple[str, object]:
    from spira_server import clock
    from spira_server.db.engine import session_scope
    from spira_server.db.models import CalendarEvent, Episode, OrderItem
    from spira_server.dev.seed import Home, seed, when

    now = clock.parse(o["shared_at"])
    hid, eid = f"h_{prefix}{k:02d}", f"ep_{prefix}{k:02d}"
    devices = {"household_id": hid, "revision": 1, "devices": home_devices(o["home"])}
    seed(Home(hid, o["home_context"]["household_types"], devices, [], []), now)
    with session_scope() as s:
        s.add(Episode(id=eid, household_id=hid, status="judged", shared_at=now, received_at=now, source_ids=[],
                      judged=True, plan_version=0, next_item_n=len(rows) + 1, next_task_n=1, next_card_ordinal=1,
                      rerun_pending=False, stage="done"))
        s.flush()
        for n, r in enumerate(rows, start=1):
            s.add(OrderItem(episode_id=eid, id=f"it_{n}", name=r["name"], type=r["type"], grp=r["grp"],
                            label=r["label"] or "clue", qty=r["qty"], attributes=r["attributes"] or [],
                            masked=bool(r["masked"])))
        for n, e in enumerate(o["home_context"]["calendar"], start=1):
            s.add(CalendarEvent(household_id=hid, id=f"c{n}", start=clock.parse(when(e["start"], now)),
                                end=clock.parse(when(e["end"], now)), tags=list(e["tags"]), tagged=True,
                                fingerprint="tune"))
    return eid, now


def auto_checks(decision: dict, answer: dict) -> dict:
    bundles = decision.get("bundles") or []
    got = bundles[0]["intent_id"] if bundles else "none"
    situation = bundles[0]["situation"] if bundles else {}
    made_up = [k for k in SITUATION if answer.get(k) == "없음" and situation.get(k)] if bundles else []
    return {"intent": got, "match": got == answer["intent_id"],
            "false_positive": answer["intent_id"] == "none" and bool(bundles),
            "made_up": made_up, "format_fail": decision.get("none_reason") == "format_fail"}


def run_round(orders_path: Path, s1_path: Path, out_dir: Path, split: str, only: set[str] | None = None) -> int:
    import os

    os.environ["KB_MODE"] = "on"
    from spira_server.db.engine import session_scope
    from spira_server.db.models import Episode
    from spira_server.pipeline import s2_context, s4_tasks
    from spira_server.pipeline.s3_intent import build_intent_message, judge_from_context
    from spira_server.settings import get_settings

    s1 = json.loads(s1_path.read_text(encoding="utf-8"))
    results = []
    for k, o in enumerate(load_orders(orders_path), start=1):
        if only and o["test_id"] not in only:
            continue
        if not only and split != "all" and o["split"] != split:
            continue
        rows = s1[o["test_id"]]
        eid, now = seed_order(o, rows, k)
        items = [{"type": r["type"], "qty": r["qty"], "attributes": r["attributes"] or []} for r in rows if not r["masked"]]
        rec = {"order": o, "s3": {}}
        for cond, home in (("C1", "off"), ("C2", "on")):
            os.environ["HOME_CONTEXT"] = home
            get_settings.cache_clear()
            ctx = s2_context.build_context(eid)
            decision = judge_from_context(ctx, items, episode_id=eid)
            rec["s3"][cond] = {"message": build_intent_message(ctx, items), "decision": decision,
                               "checks": auto_checks(decision, o["answer"])}
        with session_scope() as s:
            s.get(Episode, eid).intent = rec["s3"]["C2"]["decision"]
        prepared = s4_tasks.prepare(eid, now=now)
        result = s4_tasks.generate(eid, now=now)
        situation = [d for d in result.drafts if d.source == "situation"]
        rec["s4"] = {"message": prepared.message, "dropped": result.dropped,
                     "drafts": [{"source": d.source, "way": d.way, "need": d.need, "line": d.line,
                                 "room": d.target_room, "actions": d.actions, "trigger": d.trigger, "end": d.end}
                                for d in result.drafts],
                     "situation_tasks": len(situation), "held": sum(1 for d in situation if d.held)}
        results.append(rec)
        c1, c2 = rec["s3"]["C1"]["checks"], rec["s3"]["C2"]["checks"]
        print(o["test_id"], "C1", c1["intent"], "C2", c2["intent"], "S4", len(situation), "tasks")
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=1, default=str),
                                          encoding="utf-8")
    (out_dir / "review.html").write_text(review_html(results, out_dir.name), encoding="utf-8")
    print("wrote", out_dir / "review.html")
    return 0


def rescore(orders_path: Path, out_dir: Path) -> int:
    answers = {o["test_id"]: o for o in load_orders(orders_path)}
    path = out_dir / "results.json"
    results = json.loads(path.read_text(encoding="utf-8"))
    for rec in results:
        rec["order"] = answers[rec["order"]["test_id"]]
        for c in ("C1", "C2"):
            rec["s3"][c]["checks"] = auto_checks(rec["s3"][c]["decision"], rec["order"]["answer"])
    path.write_text(json.dumps(results, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    (out_dir / "review.html").write_text(review_html(results, out_dir.name), encoding="utf-8")
    print("rescored", out_dir / "review.html")
    return 0


def flagged(rec: dict) -> bool:
    checks = [rec["s3"][c]["checks"] for c in ("C1", "C2")]
    no_tasks = rec["order"]["answer"]["intent_id"] != "none" and rec["s4"]["situation_tasks"] == 0
    return no_tasks or any(not x["match"] or x["false_positive"] or x["made_up"] or x["format_fail"] for x in checks)


def review_html(results: list[dict], label: str) -> str:
    import html

    from spira_server.kb.lists import get_lists

    lists = get_lists()
    esc = lambda x: html.escape(str(x))  # noqa: E731

    def s3_box(cond: str, r: dict) -> str:
        d, c = r["decision"], r["checks"]
        flags = " · ".join(x for x in [
            "의도 맞음" if c["match"] else "의도 틀림", "거짓 양성" if c["false_positive"] else "",
            f"지어냄 {', '.join(c['made_up'])}" if c["made_up"] else "", "형식 실패" if c["format_fail"] else ""] if x)
        body = ""
        for b in d.get("bundles") or []:
            sit = " · ".join(f"{k} {b['situation'].get(k) or '—'}" for k in SITUATION)
            body += (f"<p><b>{esc(lists.intent_name(b['intent_id']))}</b> — {esc(b.get('intent_text') or '')}</p>"
                     f"<p class='sub'>{esc(sit)} · 일정 {esc(b.get('calendar_event_id') or '—')}</p>"
                     f"<p class='sub'>물건: {esc(', '.join(b['items']))}</p>")
        if not d.get("bundles"):
            body = f"<p>의도 없음 ({esc(d.get('none_reason') or '')})</p>"
        cls = "ok" if c["match"] and not c["made_up"] and not c["false_positive"] else "bad"
        return (f"<div><h3>S3 {cond} <span class='{cls}'>{esc(flags)}</span></h3>{body}"
                f"<details><summary>입력 메시지</summary><pre>{esc(r['message'])}</pre></details></div>")

    def s4_box(r: dict) -> str:
        rows = ""
        for t in r["drafts"]:
            acts = "; ".join(f"{a.get('device')}.{a.get('cmd')} {json.dumps(a.get('value'), ensure_ascii=False)}"
                             if a.get("value") is not None else f"{a.get('device')}.{a.get('cmd')}" for a in t["actions"])
            rows += (f"<tr><td>{esc(t['source'])}/{esc(t['way'])}</td><td>{esc(t['line'] or t['need'] or '')}</td>"
                     f"<td>{esc(acts)}</td><td>{esc(json.dumps(t['trigger'], ensure_ascii=False))}</td>"
                     f"<td>{esc(json.dumps(t['end'], ensure_ascii=False))}</td></tr>")
        dropped = f"<p class='sub'>버린 할 일: {esc(r['dropped'])}</p>" if r["dropped"] else ""
        table = (f"<table><tr><th>종류</th><th>줄</th><th>동작</th><th>방아쇠</th><th>끝</th></tr>{rows}</table>"
                 if rows else "<p>할 일 없음</p>")
        msg = f"<details><summary>입력 메시지</summary><pre>{esc(r['message'])}</pre></details>" if r["message"] else ""
        return f"<h3>S4 (C2 결과) 상황 할 일 {r['situation_tasks']}개 · 보류 {r['held']}</h3>{table}{dropped}{msg}"

    parts = []
    for rec in sorted(results, key=lambda r: (not flagged(r), r["order"]["test_id"])):
        o, a = rec["order"], rec["order"]["answer"]
        cal = ", ".join(f"{e['start']}~{e['end']} {'/'.join(e['tags'])}" for e in o["home_context"]["calendar"]) or "없음"
        ans = " · ".join(f"{k} {a[k]}" for k in ("core", *SITUATION, "when"))
        parts.append(
            f"<section class='{'flag' if flagged(rec) else ''}'><h2>{esc(o['test_id'])} · {esc(o['type'])} · "
            f"{esc(o['home'])} 집 · 정답 {esc(lists.intent_name(a['intent_id']))}</h2>"
            f"<p class='sub'>정답: {esc(ans)}</p><p class='sub'>가구: {esc(', '.join(o['home_context']['household_types']))}"
            f" · 캘린더: {esc(cal)}</p><div class='two'>{s3_box('C1', rec['s3']['C1'])}{s3_box('C2', rec['s3']['C2'])}</div>"
            f"{s4_box(rec['s4'])}</section>")
    n = len(results)
    stat = lambda c, key: sum(1 for r in results if r["s3"][c]["checks"][key])  # noqa: E731
    head = (f"<p>{n}개 · 의도 맞음 C1 {stat('C1', 'match')}/{n} · C2 {stat('C2', 'match')}/{n} · "
            f"거짓 양성 C1 {stat('C1', 'false_positive')} · C2 {stat('C2', 'false_positive')} · "
            f"지어냄 C1 {stat('C1', 'made_up')} · C2 {stat('C2', 'made_up')} · "
            f"할 일 0개(의도 있음) {sum(1 for r in results if r['order']['answer']['intent_id'] != 'none' and r['s4']['situation_tasks'] == 0)}"
            f" · 확인할 주문(위쪽) {sum(1 for r in results if flagged(r))}</p>")
    style = ("body{font-family:sans-serif;max-width:1200px;margin:24px auto;color:#111}section{border-top:1px solid #ccc;"
             "padding:12px 0}section.flag h2::before{content:'● ';color:#a00}h2{font-size:17px;margin:4px 0}"
             "h3{font-size:14px;margin:8px 0 4px}.sub{color:#555;margin:2px 0;font-size:13px}p{margin:3px 0}"
             ".two{display:flex;gap:28px}.two>div{flex:1}.ok{color:#060;font-weight:normal}.bad{color:#a00;font-weight:normal}"
             "table{border-collapse:collapse;font-size:12px;width:100%}td,th{border:1px solid #ddd;padding:3px 6px;"
             "vertical-align:top;text-align:left}pre{white-space:pre-wrap;font-size:11px;background:#f6f6f6;padding:8px}")
    return (f"<!DOCTYPE html><meta charset='utf-8'><title>튜닝 {label}</title><style>{style}</style>"
            f"<h1>튜닝 검토 {esc(label)}</h1>{head}{''.join(parts)}")


TUNED_LABELS = ("r0", "r1", "r2a", "r3a", "r3b", "check")
TRIAL_CONDS = ("C0", "C1", "C1-섞음")


def trial_orders(orders: list[dict]) -> list[tuple[int, dict, set[str]]]:
    kept, seen = [], {}
    for k, o in enumerate(orders, start=1):
        pid = o.get("pair_id")
        if pid and pid in seen:
            seen[pid][2].add(o["answer"]["intent_id"])
            continue
        entry = (k, o, {o["answer"]["intent_id"]})
        kept.append(entry)
        if pid:
            seen[pid] = entry
    return kept


def trial_got(decision: dict) -> str:
    bundles = decision.get("bundles") or []
    return bundles[0]["intent_id"] if bundles else "none"


def trial_checks(decision: dict, accepted: set[str]) -> dict:
    got = trial_got(decision)
    return {"intent": got, "match": got in accepted, "false_positive": accepted == {"none"} and got != "none",
            "format_fail": decision.get("none_reason") == "format_fail"}


def kb_top(kb: dict) -> str | None:
    rows = lift_rows(kb)
    return rows[0][0] if rows else None


def donor_for(i: int, kept: list, contexts: list[dict]) -> int:
    n = len(kept)
    for step in range(n):
        j = (i + n // 2 + step) % n
        if j == i:
            continue
        kb = contexts[j]["for_intent"].get("kb_neighbors") or {}
        if kb.get("note") or not kb.get("intent_counts") or not kept[j][2].isdisjoint(kept[i][2]):
            continue
        top = kb_top(kb)
        if top and top not in kept[i][2]:
            return j
    return (i + 1) % n


def sonnet_baseline(out_root: Path, kept: list) -> dict[str, bool]:
    latest: dict[str, dict] = {}
    for label in TUNED_LABELS:
        path = out_root / label / "results.json"
        if not path.exists():
            continue
        for rec in json.loads(path.read_text(encoding="utf-8")):
            latest[rec["order"]["test_id"]] = rec["s3"]["C1"]["decision"]
    pair_of = {o["test_id"]: (o.get("pair_id"), acc) for _, o, acc in kept}
    ids_by_pair: dict[str, list[str]] = {}
    for o in load_orders(TUNING / "orders.json"):
        if o.get("pair_id"):
            ids_by_pair.setdefault(o["pair_id"], []).append(o["test_id"])
    result = {}
    for tid, (pid, acc) in pair_of.items():
        cands = ids_by_pair.get(pid, [tid]) if pid else [tid]
        got = [trial_got(latest[c]) for c in cands if c in latest]
        if got:
            result[tid] = any(g in acc for g in got)
    return result


def run_trial(orders_path: Path, s1_path: Path, out_dir: Path, rerun: bool = True) -> int:
    import copy
    import os

    os.environ["KB_MODE"] = "on"
    os.environ["HOME_CONTEXT"] = "off"
    from spira_server.pipeline import s2_context
    from spira_server.pipeline.s3_intent import build_intent_message, judge_from_context
    from spira_server.settings import get_settings

    get_settings.cache_clear()
    settings = get_settings()
    s1 = json.loads(s1_path.read_text(encoding="utf-8"))
    kept = trial_orders(load_orders(orders_path))
    seeded, contexts = [], []
    for k, o, _ in kept:
        rows = s1[o["test_id"]]
        eid, _now = seed_order(o, rows, k)
        items = [{"type": r["type"], "qty": r["qty"], "attributes": r["attributes"] or []}
                 for r in rows if not r["masked"]]
        seeded.append((eid, items))
        contexts.append(s2_context.build_context(eid))
    results = []
    for i, (k, o, accepted) in enumerate(kept):
        eid, items = seeded[i]
        c1 = contexts[i]
        c0 = copy.deepcopy(c1)
        c0["for_intent"].pop("kb_neighbors", None)
        j = donor_for(i, kept, contexts)
        mixed = copy.deepcopy(c1)
        mixed["for_intent"]["kb_neighbors"] = copy.deepcopy(contexts[j]["for_intent"].get("kb_neighbors"))
        rec = {"order": o, "accepted": sorted(accepted), "donor": kept[j][1]["test_id"], "runs": {}, "rerun": {}}
        for cond, ctx in (("C0", c0), ("C1", c1), ("C1-섞음", mixed)):
            decision = judge_from_context(ctx, items, episode_id=eid)
            rec["runs"][cond] = {"message": build_intent_message(ctx, items), "decision": decision,
                                 "checks": trial_checks(decision, accepted)}
        if rerun and rec["runs"]["C0"]["checks"]["match"] != rec["runs"]["C1"]["checks"]["match"]:
            for cond, ctx in (("C0", c0), ("C1", c1)):
                decision = judge_from_context(ctx, items, episode_id=eid)
                rec["rerun"][cond] = {"decision": decision, "checks": trial_checks(decision, accepted)}
        results.append(rec)
        line = " ".join(f"{c} {rec['runs'][c]['checks']['intent']}" for c in TRIAL_CONDS)
        print(o["test_id"], line, "rerun" if rec["rerun"] else "")
    baseline = sonnet_baseline(out_dir.parent, kept)
    summary = trial_summary(results, baseline)
    summary["model"] = f"{settings.llm_provider} {settings.llm_model}"
    summary["kb"] = settings.kb_version
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "trial.json").write_text(json.dumps({"summary": summary, "results": results}, ensure_ascii=False,
                                                   indent=1, default=str), encoding="utf-8")
    (out_dir / "trial.html").write_text(trial_html(results, summary, out_dir.name), encoding="utf-8")
    print(json.dumps({k: v for k, v in summary.items() if k != "verdicts"}, ensure_ascii=False))
    print("wrote", out_dir / "trial.html")
    return 0


def trial_summary(results: list[dict], baseline: dict[str, bool]) -> dict:
    n = len(results)
    ok = {c: sum(r["runs"][c]["checks"]["match"] for r in results) for c in TRIAL_CONDS}
    none_orders = [r for r in results if r["accepted"] == ["none"]]
    fp = {c: sum(r["runs"][c]["checks"]["false_positive"] for r in none_orders) for c in TRIAL_CONDS}
    fmt = sum(r["runs"][c]["checks"]["format_fail"] for r in results for c in TRIAL_CONDS)
    fmt += sum(x["checks"]["format_fail"] for r in results for x in r["rerun"].values())
    b = sum(1 for r in results if not r["runs"]["C0"]["checks"]["match"] and r["runs"]["C1"]["checks"]["match"])
    c = sum(1 for r in results if r["runs"]["C0"]["checks"]["match"] and not r["runs"]["C1"]["checks"]["match"])
    reran = [r for r in results if r["rerun"]]
    flipped = sum(1 for r in reran if any(r["rerun"][x]["checks"]["match"] != r["runs"][x]["checks"]["match"]
                                          for x in ("C0", "C1")))
    base_ok = sum(1 for r in results if baseline.get(r["order"]["test_id"]))
    base_n = sum(1 for r in results if r["order"]["test_id"] in baseline)
    terra_on_base = sum(1 for r in results if r["order"]["test_id"] in baseline and r["runs"]["C1"]["checks"]["match"])
    verdicts = [
        ("① 형식", f"형식 실패 {fmt}개", "멈춤: 프롬프트 · 공급자 점검" if fmt >= 2 else "통과"),
        ("② Terra 수준", f"C1 {terra_on_base}/{base_n} · 튜닝 Sonnet C1 {base_ok}/{base_n}",
         "멈춤: 프롬프트가 Terra에 맞는지" if base_ok - terra_on_base >= 3 else "통과"),
        ("③ 거짓 양성", f"의도 없음 {len(none_orders)}개 중 C0 {fp['C0']} · C1 {fp['C1']}",
         "멈춤: KB 아이 방학 문제부터" if fp["C1"] > fp["C0"] else "통과"),
        ("④ 흔들림", f"갈린 {len(reran)}개 중 다시 돌리면 뒤집힘 {flipped}",
         "⑤와 함께 구성 조정" if reran and flipped * 2 > len(reran) else "통과"),
        ("⑤ 효과 신호", f"KB 덕에 맞힘 {b} · KB 때문에 틀림 {c}", "애매한 주문을 늘림" if b - c <= 1 else "통과"),
        ("C1-섞음", f"C0 {ok['C0']} · C1 {ok['C1']} · C1-섞음 {ok['C1-섞음']} (/{n})",
         "본 평가에 C1-섞음 추가" if ok["C1-섞음"] >= ok["C1"] - 1 and ok["C1"] > ok["C0"] else "통과"),
    ]
    return {"n": n, "match": ok, "false_positive": fp, "format_fail": fmt, "b": b, "c": c, "reran": len(reran),
            "flipped": flipped, "sonnet_c1": f"{base_ok}/{base_n}", "verdicts": verdicts}


def trial_html(results: list[dict], summary: dict, label: str) -> str:
    import html

    from spira_server.kb.lists import get_lists

    lists = get_lists()
    esc = lambda x: html.escape(str(x))  # noqa: E731
    name = lambda i: lists.intent_name(i) if i != "none" else "의도 없음"  # noqa: E731

    def cell(x: dict) -> str:
        c = x["checks"]
        mark = "✓" if c["match"] else "✗"
        cls = "ok" if c["match"] else "bad"
        return f"<td class='{cls}'>{mark} {esc(name(c['intent']))}{' · 형식 실패' if c['format_fail'] else ''}</td>"

    rows = []
    for r in results:
        o = r["order"]
        again = " / ".join(f"{k} {'✓' if v['checks']['match'] else '✗'} {name(v['checks']['intent'])}"
                           for k, v in r["rerun"].items()) or "—"
        rows.append(f"<tr><td>{esc(o['test_id'])}</td><td>{esc(o['type'])}</td>"
                    f"<td>{esc(' / '.join(name(a) for a in r['accepted']))}</td>"
                    + "".join(cell(r["runs"][c]) for c in TRIAL_CONDS)
                    + f"<td>{esc(again)}</td><td>{esc(r['donor'])}</td></tr>")
    verdict = "".join(f"<tr><td>{esc(a)}</td><td>{esc(b)}</td>"
                      f"<td class='{'ok' if c == '통과' else 'bad'}'>{esc(c)}</td></tr>"
                      for a, b, c in summary["verdicts"])
    details = []
    for r in results:
        boxes = "".join(f"<details><summary>{esc(c)} 입력 메시지</summary>"
                        f"<pre>{esc(r['runs'][c]['message'])}</pre></details>" for c in TRIAL_CONDS)
        texts = ""
        for c in TRIAL_CONDS:
            d = r["runs"][c]["decision"]
            said = (d.get("bundles") or [{}])[0].get("intent_text") or d.get("none_reason") or ""
            texts += f"<p class='sub'>{esc(c)}: {esc(said)}</p>"
        items = ", ".join(i["name"] for i in r["order"]["items_raw"])
        details.append(f"<section><h3>{esc(r['order']['test_id'])} · {esc(items)}</h3>{texts}{boxes}</section>")
    style = ("body{font-family:sans-serif;max-width:1200px;margin:24px auto;color:#111}"
             "table{border-collapse:collapse;font-size:13px;margin:8px 0}"
             "td,th{border:1px solid #ccc;padding:4px 8px;text-align:left;vertical-align:top}"
             ".ok{color:#060}.bad{color:#a00}.sub{color:#444;font-size:13px;margin:2px 0}"
             "section{border-top:1px solid #ddd;padding:8px 0}h3{font-size:14px;margin:4px 0}"
             "pre{white-space:pre-wrap;font-size:11px;background:#f6f6f6;padding:8px}")
    head = (f"<p>{esc(summary['model'])} · {esc(summary['kb'])} · 주문 {summary['n']}개 "
            f"(짝은 한 번, 둘 중 하나면 정답) · C1-섞음 = 오른쪽 끝 주문의 KB 칸</p>")
    order_head = ("<tr><th>주문</th><th>유형</th><th>정답</th><th>C0</th><th>C1</th><th>C1-섞음</th>"
                  "<th>다시 돌림</th><th>섞음 KB 출처</th></tr>")
    return (f"<!DOCTYPE html><meta charset='utf-8'><title>시험 실행 {esc(label)}</title><style>{style}</style>"
            f"<h1>시험 실행 {esc(label)}</h1>{head}"
            f"<h2>판정</h2><table><tr><th>보는 것</th><th>결과</th><th>할 일</th></tr>{verdict}</table>"
            f"<h2>주문별</h2><table>{order_head}{''.join(rows)}</table>"
            f"<h2>출력 문장 · 입력</h2>{''.join(details)}")


def norm(s: str) -> str:
    return s.replace(" ", "")


def kb_verdict(gold: str, block: dict, lifts: list) -> str:
    if block.get("note"):
        return "사례 부족"
    if gold == "none":
        top = lifts[0] if lifts else None
        row = next((r for r in block.get("intent_counts") or [] if top and r["intent_id"] == top[0]), None)
        return "위험" if row and row["n"] >= 10 and row["share"] >= 0.2 else "안전"
    rank = next((k + 1 for k, r in enumerate(lifts) if r[0] == gold), None)
    if rank == 1:
        return "맞음"
    if rank in (2, 3):
        return "정답 2~3등"
    return "틀린 쪽"


def run_kbcheck(orders_path: Path, s1_path: Path, out_dir: Path) -> int:
    import html
    from collections import Counter

    from spira_server.config import get_config
    from spira_server.db.engine import kb_engine
    from spira_server.kb import embedding
    from spira_server.kb.lists import get_lists
    from spira_server.kb.search import base_counts, search
    from spira_server.pipeline.s2_context import summarize_neighbors
    from spira_server.settings import get_settings

    settings, cfg, lists = get_settings(), get_config(), get_lists()
    n = cfg.numbers
    s1 = json.loads(s1_path.read_text(encoding="utf-8"))
    base = base_counts(kb_engine(), kb_version_number=settings.kb_version_number, sample=settings.kb_sample)
    total = sum(base.values())
    rows = []
    for o in load_orders(orders_path):
        types = list(dict.fromkeys(r["type"] for r in s1[o["test_id"]] if not r["masked"] and r["type"]))
        cases = search(kb_engine(), embedding.embed_basket(types), kb_version_number=settings.kb_version_number,
                       sample=settings.kb_sample, limit=n.search_limit)
        block, used = summarize_neighbors(cases, types, [], [], home=False, n=n, lists=lists, sim_floor=n.sim_floor,
                                          max_use=n.max_use, base=base)
        lifts = lift_rows(block)
        gold = o["answer"]["intent_id"]
        mine = {norm(t) for t in types}
        kept = [c for c in cases if c.case_id in set(used)] or cases[:n.max_use]
        best = max(kept, key=lambda c: (len(mine & {norm(i) for i in c.items}), c.sim), default=None)
        overlap = sorted(mine & {norm(i) for i in best.items}) if best else []
        none_row = next((r for r in block.get("intent_counts") or [] if r["intent_id"] == "none"), None)
        rows.append({"o": o, "types": types, "block": block, "lifts": lifts, "verdict": kb_verdict(gold, block, lifts),
                     "max_sim": round(cases[0].sim, 3) if cases else 0, "above": sum(1 for c in cases if c.sim > n.sim_floor),
                     "best": best, "overlap": overlap, "none_share": none_row["share"] if none_row else None})
        print(o["test_id"], rows[-1]["verdict"], "max", rows[-1]["max_sim"], "overlap", len(overlap))
    out_dir.mkdir(parents=True, exist_ok=True)
    name = lambda i: "의도 없음" if i == "none" else lists.intent_name(i)  # noqa: E731
    by_type = {}
    for r in rows:
        by_type.setdefault(r["o"]["type"], Counter())[r["verdict"]] += 1
    leak = [r for r in rows if len(r["overlap"]) >= 3]
    summary = [f"<p>KB {html.escape(settings.kb_version)} · 전체 {total:,}건 · 기준 유사도 {n.sim_floor} · 최소 {n.min_similar} · "
               f"사용 {n.max_use} · LLM 없음</p><table><tr><th>유형</th><th>판정별 주문 수</th></tr>"]
    for t, c in by_type.items():
        summary.append(f"<tr><td>{html.escape(t)}</td><td>{html.escape(' · '.join(f'{k} {v}' for k, v in c.most_common()))}</td></tr>")
    summary.append(f"</table><p>누수 후보(같은 종류 3개 이상 겹치는 KB 사례): {len(leak)}개 "
                   f"{html.escape(', '.join(r['o']['test_id'] for r in leak))}</p>")
    order = {"틀린 쪽": 0, "위험": 1, "사례 부족": 2, "정답 2~3등": 3, "맞음": 4, "안전": 5}
    trs = []
    for r in sorted(rows, key=lambda r: (order[r["verdict"]], r["o"]["test_id"])):
        o, b = r["o"], r["block"]
        counts = " · ".join(f"{name(x['intent_id'])} {x['n']}({x['share']:.0%}/{x['base_share']:.1%})"
                            for x in (b.get("intent_counts") or [])[:4])
        top = f"{name(r['lifts'][0][0])} ×{r['lifts'][0][2]:.0f}" if r["lifts"] else "—"
        best = r["best"]
        near = (f"{name(best.intent_id)} · {html.escape(', '.join(best.items[:8]))}" if best else "")
        cls = "bad" if r["verdict"] in ("틀린 쪽", "위험") else ("ok" if r["verdict"] in ("맞음", "안전") else "")
        trs.append(f"<tr><td>{o['test_id']}<br><span class='s'>{html.escape(o['type'])}</span></td><td>{name(o['answer']['intent_id'])}</td>"
                   f"<td class='{cls}'>{r['verdict']}</td><td>{top}</td><td class='s'>{html.escape(counts) or html.escape(b.get('note', ''))}</td>"
                   f"<td>{r['max_sim']} / {r['above']}</td><td class='s'>{len(r['overlap'])} {html.escape(', '.join(r['overlap']))}<br>{near}</td>"
                   f"<td class='s'>{html.escape(' · '.join(r['types']))}</td></tr>")
    style = ("body{font-family:sans-serif;max-width:1400px;margin:24px auto;color:#111;background:#fff}table{border-collapse:collapse;"
             "font-size:12px;width:100%;margin:8px 0}td,th{border:1px solid #ccc;padding:3px 6px;vertical-align:top;text-align:left}"
             ".s{color:#555}.ok{color:#060}.bad{color:#a00;font-weight:bold}")
    head = ("<tr><th>주문</th><th>정답</th><th>판정</th><th>KB 1등 (배율)</th><th>KB 칸 상위 4 (건수 · 이번/평소)</th>"
            "<th>최대 유사도 / 기준 초과</th><th>가장 많이 겹치는 사례 (겹친 종류)</th><th>S1 종류</th></tr>")
    (out_dir / "kbcheck.html").write_text(
        f"<!DOCTYPE html><meta charset='utf-8'><title>KB 점검</title><style>{style}</style><h1>본 평가 주문 KB 점검 (C1이 받을 KB 칸)</h1>"
        f"{''.join(summary)}<p class='s'>판정: 맞음 = KB 1등(이번÷평소)이 정답 · 정답 2~3등 · 틀린 쪽 = 정답이 3등 밖 · "
        f"사례 부족 = 기준 초과 5건 미만 · 의도 없음 주문은 1등 의도가 10건 이상·20% 이상이면 위험</p>"
        f"<table>{head}{''.join(trs)}</table>", encoding="utf-8")
    print({t: dict(c) for t, c in by_type.items()}, "leak", [r["o"]["test_id"] for r in leak])
    print("wrote", out_dir / "kbcheck.html")
    return 0


def mcnemar_p(b: int, c: int) -> float:
    from math import comb

    n = b + c
    if n == 0:
        return 1.0
    tail = sum(comb(n, i) for i in range(min(b, c) + 1)) / 2 ** n
    return min(1.0, 2 * tail)


def majority(checks: list[dict]) -> dict:
    from collections import Counter

    wins = sum(1 for x in checks if x["match"])
    match = wins * 2 > len(checks)
    intents = Counter(x["intent"] for x in checks if x["match"] == match)
    return {"intent": intents.most_common(1)[0][0], "match": match,
            "false_positive": sum(1 for x in checks if x["false_positive"]) * 2 > len(checks),
            "format_fail": any(x["format_fail"] for x in checks), "votes": f"{wins}/{len(checks)}"}


def run_main(orders_path: Path, s1_path: Path, out_dir: Path, only: set[str] | None, rerun: bool = True) -> int:
    import copy
    import os

    os.environ["KB_MODE"] = "on"
    os.environ["HOME_CONTEXT"] = "off"
    from spira_server.db.engine import kb_engine
    from spira_server.kb.search import base_counts
    from spira_server.pipeline import s2_context
    from spira_server.pipeline.s3_intent import build_intent_message, judge_from_context
    from spira_server.settings import get_settings

    get_settings.cache_clear()
    settings = get_settings()
    s1 = json.loads(s1_path.read_text(encoding="utf-8"))
    orders = load_orders(orders_path)
    kept = [(k, o, {o["answer"]["intent_id"]}) for k, o in enumerate(orders, start=1)]
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / "results.json"
    done = {r["order"]["test_id"]: r for r in json.loads(path.read_text(encoding="utf-8"))} if path.exists() else {}
    seeded, contexts = [], []
    for k, o, _ in kept:
        rows = s1[o["test_id"]]
        eid, _now = seed_order(o, rows, k, prefix="main")
        items = [{"type": r["type"], "qty": r["qty"], "attributes": r["attributes"] or []}
                 for r in rows if not r["masked"]]
        seeded.append((eid, items))
        contexts.append(s2_context.build_context(eid))
    print("contexts", len(contexts))
    for i, (k, o, accepted) in enumerate(kept):
        if only and o["test_id"] not in only:
            continue
        if o["test_id"] in done:
            continue
        eid, items = seeded[i]
        c1 = contexts[i]
        c0 = copy.deepcopy(c1)
        c0["for_intent"].pop("kb_neighbors", None)
        j = donor_for(i, kept, contexts)
        mixed = copy.deepcopy(c1)
        mixed["for_intent"]["kb_neighbors"] = copy.deepcopy(contexts[j]["for_intent"].get("kb_neighbors"))
        kb = c1["for_intent"].get("kb_neighbors") or {}
        rec = {"order": o, "accepted": sorted(accepted), "donor": kept[j][1]["test_id"],
               "kb_verdict": kb_verdict(o["answer"]["intent_id"], kb, lift_rows(kb)), "runs": {}, "rerun": {}}
        ctxs = {"C0": c0, "C1": c1, "C1-섞음": mixed}
        for cond in TRIAL_CONDS:
            decision = judge_from_context(ctxs[cond], items, episode_id=eid)
            rec["runs"][cond] = {"message": build_intent_message(ctxs[cond], items), "decision": decision,
                                 "checks": trial_checks(decision, accepted)}
        if rerun and rec["runs"]["C0"]["checks"]["match"] != rec["runs"]["C1"]["checks"]["match"]:
            for cond in ("C0", "C1"):
                rec["rerun"][cond] = []
                for _ in range(2):
                    decision = judge_from_context(ctxs[cond], items, episode_id=eid)
                    rec["rerun"][cond].append({"decision": decision, "checks": trial_checks(decision, accepted)})
        rec["final"] = {c: majority([rec["runs"][c]["checks"]] + [x["checks"] for x in rec["rerun"].get(c, [])])
                        for c in TRIAL_CONDS}
        done[o["test_id"]] = rec
        path.write_text(json.dumps(list(done.values()), ensure_ascii=False, indent=1, default=str), encoding="utf-8")
        f = rec["final"]
        print(o["test_id"], " ".join(f"{c} {f[c]['intent']}{'' if f[c]['match'] else '✗'}" for c in TRIAL_CONDS),
              "rerun" if rec["rerun"] else "")
    results = [done[o["test_id"]] for o in orders if o["test_id"] in done]
    base = base_counts(kb_engine(), kb_version_number=settings.kb_version_number, sample=settings.kb_sample)
    meta = {"model": f"{settings.llm_provider} {settings.llm_model}", "kb": settings.kb_version,
            "kb_cases": sum(base.values()), "label": out_dir.name}
    summary = main_summary(results)
    (out_dir / "summary.json").write_text(json.dumps({"meta": meta, **summary}, ensure_ascii=False, indent=1),
                                          encoding="utf-8")
    (out_dir / "review.html").write_text(main_html(results, summary, meta), encoding="utf-8")
    print(json.dumps({k: v for k, v in summary.items() if k != "by_type"}, ensure_ascii=False))
    print("wrote", out_dir / "review.html")
    return 0


def main_summary(results: list[dict]) -> dict:
    n = len(results)
    acc = {c: sum(r["final"][c]["match"] for r in results) for c in TRIAL_CONDS}
    none = [r for r in results if r["accepted"] == ["none"]]
    fp = {c: sum(r["final"][c]["false_positive"] for r in none) for c in TRIAL_CONDS}
    b = sum(1 for r in results if not r["final"]["C0"]["match"] and r["final"]["C1"]["match"])
    c = sum(1 for r in results if r["final"]["C0"]["match"] and not r["final"]["C1"]["match"])
    bs = sum(1 for r in results if not r["final"]["C0"]["match"] and r["final"]["C1-섞음"]["match"])
    cs = sum(1 for r in results if r["final"]["C0"]["match"] and not r["final"]["C1-섞음"]["match"])
    by_type = {}
    for r in results:
        t = by_type.setdefault(r["order"]["type"], {"n": 0, **{cond: 0 for cond in TRIAL_CONDS}})
        t["n"] += 1
        for cond in TRIAL_CONDS:
            t[cond] += r["final"][cond]["match"]
    fmt = sum(r["final"][cond]["format_fail"] for r in results for cond in TRIAL_CONDS)
    return {"n": n, "accuracy": acc, "none_orders": len(none), "false_positive": fp, "b": b, "c": c,
            "p_mcnemar": round(mcnemar_p(b, c), 4), "shuffled_b": bs, "shuffled_c": cs,
            "p_shuffled": round(mcnemar_p(bs, cs), 4), "format_fail": fmt,
            "reran": sum(1 for r in results if r["rerun"]), "by_type": by_type}


def main_html(results: list[dict], s: dict, meta: dict) -> str:
    import html

    from spira_server.kb.lists import get_lists

    lists = get_lists()
    esc = lambda x: html.escape(str(x))  # noqa: E731
    name = lambda i: "의도 없음" if i == "none" else lists.intent_name(i)  # noqa: E731
    n = s["n"] or 1
    pct = lambda x: f"{x}/{n} ({x / n:.0%})"  # noqa: E731
    acc_cells = "".join(f"<td>{pct(s['accuracy'][c])}</td>" for c in TRIAL_CONDS)
    fp_cells = "".join(f"<td>{s['false_positive'][c]}</td>" for c in TRIAL_CONDS)
    head = (f"<p>{esc(meta['model'])} · {esc(meta['kb'])} ({meta['kb_cases']:,}건) · 주문 {s['n']}개 · "
            f"갈린 주문 다시 {s['reran']}개 · 형식 실패 {s['format_fail']}</p>"
            f"<table><tr><th></th><th>C0</th><th>C1</th><th>C1-섞음</th></tr>"
            f"<tr><td>의도 정확도</td>{acc_cells}</tr><tr><td>거짓 양성 (의도 없음 {s['none_orders']})</td>{fp_cells}</tr></table>"
            f"<p><b>C1 vs C0</b>: KB 덕에 맞힘 {s['b']} · KB 때문에 틀림 {s['c']} · McNemar p = {s['p_mcnemar']}<br>"
            f"<b>C1-섞음 vs C0</b>: 맞힘 {s['shuffled_b']} · 틀림 {s['shuffled_c']} · p = {s['p_shuffled']}</p>")
    types = "".join(f"<tr><td>{esc(t)}</td><td>{v['n']}</td>{''.join(f'<td>{v[c]}</td>' for c in TRIAL_CONDS)}</tr>"
                    for t, v in s["by_type"].items())
    head += f"<table><tr><th>유형</th><th>주문</th><th>C0</th><th>C1</th><th>C1-섞음</th></tr>{types}</table>"

    def cell(f: dict) -> str:
        return (f"<td class='{'ok' if f['match'] else 'bad'}'>{'✓' if f['match'] else '✗'} {esc(name(f['intent']))}"
                f"<span class='s'> {f['votes']}</span></td>")

    def rank(r: dict) -> tuple:
        f = r["final"]
        changed = f["C0"]["match"] != f["C1"]["match"]
        return (0 if changed else 1, 0 if not f["C1"]["match"] else 1, r["order"]["test_id"])

    rows, details = [], []
    for r in sorted(results, key=rank):
        o, f = r["order"], r["final"]
        tag = ""
        if f["C0"]["match"] != f["C1"]["match"]:
            tag = "KB 덕" if f["C1"]["match"] else "KB 때문"
        rows.append(f"<tr><td><a href='#{o['test_id']}'>{o['test_id']}</a><br><span class='s'>{esc(o['type'])}</span></td>"
                    f"<td>{esc(name(o['answer']['intent_id']))}</td>{''.join(cell(f[c]) for c in TRIAL_CONDS)}"
                    f"<td><b>{tag}</b></td><td class='s'>{esc(r['kb_verdict'])}</td></tr>")
        texts = ""
        for c in TRIAL_CONDS:
            d = r["runs"][c]["decision"]
            said = (d.get("bundles") or [{}])[0].get("intent_text") or d.get("none_reason") or ""
            texts += f"<p class='s'><b>{c}</b>: {esc(said)}</p>"
        boxes = "".join(f"<details><summary>{c} 입력</summary><pre>{esc(r['runs'][c]['message'])}</pre></details>"
                        for c in ("C0", "C1"))
        items = ", ".join(i["name"] for i in o["items_raw"])
        details.append(f"<section id='{o['test_id']}'><h3>{o['test_id']} · 정답 {esc(name(o['answer']['intent_id']))}</h3>"
                       f"<p class='s'>{esc(items)}</p>{texts}{boxes}</section>")
    style = ("body{font-family:sans-serif;max-width:1250px;margin:24px auto;color:#111;background:#fff}table{border-collapse:collapse;"
             "font-size:13px;margin:8px 0}td,th{border:1px solid #ccc;padding:4px 8px;text-align:left;vertical-align:top}"
             ".ok{color:#060}.bad{color:#a00}.s{color:#555;font-size:12px}section{border-top:1px solid #ddd;padding:8px 0}"
             "h3{font-size:14px;margin:4px 0}pre{white-space:pre-wrap;font-size:11px;background:#f6f6f6;padding:8px}")
    table = ("<table><tr><th>주문</th><th>정답</th><th>C0</th><th>C1</th><th>C1-섞음</th><th>변화</th><th>KB 점검</th></tr>"
             f"{''.join(rows)}</table>")
    return (f"<!DOCTYPE html><meta charset='utf-8'><title>본 평가 {esc(meta['label'])}</title><style>{style}</style>"
            f"<h1>본 평가 {esc(meta['label'])}</h1>{head}<h2>주문별 (갈린 주문 먼저, 숫자 = 맞힌 횟수/돌린 횟수)</h2>{table}"
            f"<h2>출력 문장 · 입력</h2>{''.join(details)}")


GRADE_FIELDS = ("core", "event", "guests", "activity", "theme")


def chosen_decision(rec: dict, cond: str) -> dict:
    final = rec["final"][cond]["intent"]
    cands = [rec["runs"][cond]["decision"]] + [x["decision"] for x in rec["rerun"].get(cond, [])]
    return next((d for d in cands if trial_got(d) == final), cands[0])


def grade_inputs(o: dict, decision: dict) -> tuple[dict, dict, list[str]]:
    a = o["answer"]
    bundles = decision.get("bundles") or []
    out = {"core": bundles[0].get("intent_text") if bundles else None}
    out.update({k: (bundles[0]["situation"].get(k) if bundles else None) for k in SITUATION})
    fixed, ask = {}, []
    for k in GRADE_FIELDS:
        gold, got = a.get(k, "없음"), out.get(k)
        if gold == "없음":
            fixed[k] = -1 if got else 2
        elif not got:
            fixed[k] = 0
        else:
            ask.append(k)
    return out, fixed, ask


def grade_level(o: dict, f: dict, scores: dict) -> str:
    if o["answer"]["intent_id"] == "none":
        return "실패" if f["false_positive"] else "완벽"
    if not f["match"] or f["format_fail"] or any(v == -1 for v in scores.values()):
        return "실패"
    total = sum(scores.values())
    return "완벽" if total == 10 else ("충분함" if total >= 8 else "방향만 맞음")


def run_grade(results_path: Path, out_dir: Path, seed: int = 1203) -> int:
    import random
    from typing import Literal, Optional

    from pydantic import BaseModel

    from spira_server.llm.client import call_with_retry, get_llm
    from spira_server.settings import get_settings

    class Grade(BaseModel):
        core: Optional[Literal[0, 1, 2]] = None
        event: Optional[Literal[0, 1, 2]] = None
        guests: Optional[Literal[0, 1, 2]] = None
        activity: Optional[Literal[0, 1, 2]] = None
        theme: Optional[Literal[0, 1, 2]] = None
        notes: str = ""

    settings = get_settings()
    system = (SERVER / "eval" / "main" / "grade_system.txt").read_text(encoding="utf-8")
    results = json.loads(results_path.read_text(encoding="utf-8"))
    path = out_dir / "grades.json"
    done = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    jobs = [(r, c) for r in results for c in ("C0", "C1")]
    random.Random(seed).shuffle(jobs)
    llm = get_llm()
    for r, cond in jobs:
        o = r["order"]
        key = f"{o['test_id']}|{cond}"
        if key in done:
            continue
        out, fixed, ask = grade_inputs(o, chosen_decision(r, cond))
        if o["answer"]["intent_id"] == "none":
            fixed, ask = {}, []
        scores, notes = dict(fixed), ""
        if ask:
            a = o["answer"]
            user = ("[이번 주문 물건]\n" + "\n".join(f"- {i['name']}" for i in o["items_raw"]) +
                    "\n\n[정답]\n" + "\n".join(f"- {k}: {a[k]}" for k in ask) +
                    "\n\n[출력]\n" + "\n".join(f"- {k}: {out[k]}" for k in ask) +
                    "\n\n[채점할 칸]\n" + ", ".join(ask))
            res = call_with_retry(llm, stage="grade", system=system, user=user, schema=Grade,
                                  retry_template="형식이 맞지 않는다:\n{ERRORS}\n스키마대로 다시 답한다.", default=None,
                                  check=lambda g: [f"{k} 점수가 없음" for k in ask if getattr(g, k) is None])
            if res.ok:
                scores.update({k: getattr(res.value, k) for k in ask})
                notes = res.value.notes
            else:
                scores.update({k: 0 for k in ask})
                notes = "grader format_fail"
        f = r["final"][cond]
        done[key] = {"test_id": o["test_id"], "cond": cond, "type": o["type"], "out": out, "scores": scores,
                     "asked": ask, "notes": notes, "total": sum(scores.values()), "level": grade_level(o, f, scores)}
        out_dir.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(done, ensure_ascii=False, indent=1), encoding="utf-8")
        print(key, done[key]["total"], done[key]["level"], ask)
    summary = grade_summary(results, done)
    summary["grader"] = f"{settings.llm_provider} {settings.llm_model}"
    (out_dir / "grade_summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    (out_dir / "human20.html").write_text(human_html(results, done, seed), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False))
    print("wrote", out_dir / "grade_summary.json", out_dir / "human20.html")
    return 0


def wilcoxon_p(diffs: list[float]) -> float:
    d = [x for x in diffs if x != 0]
    if not d:
        return 1.0
    try:
        from scipy.stats import wilcoxon

        return float(wilcoxon(d).pvalue)
    except ImportError:
        from math import erf, sqrt

        ranked = sorted(range(len(d)), key=lambda i: abs(d[i]))
        ranks = [0.0] * len(d)
        i = 0
        while i < len(d):
            j = i
            while j + 1 < len(d) and abs(d[ranked[j + 1]]) == abs(d[ranked[i]]):
                j += 1
            for t in range(i, j + 1):
                ranks[ranked[t]] = (i + j) / 2 + 1
            i = j + 1
        w = sum(rk for rk, x in zip(ranks, d) if x > 0)
        n = len(d)
        mu, sd = n * (n + 1) / 4, sqrt(n * (n + 1) * (2 * n + 1) / 24)
        z = max(0.0, abs(w - mu) - 0.5) / sd
        return min(1.0, 2 * (1 - 0.5 * (1 + erf(z / sqrt(2)))))


def grade_summary(results: list[dict], done: dict) -> dict:
    from collections import Counter

    intent = [r for r in results if r["order"]["answer"]["intent_id"] != "none"]
    mean = {c: round(sum(done[f"{r['order']['test_id']}|{c}"]["total"] for r in intent) / max(1, len(intent)), 2)
            for c in ("C0", "C1")}
    diffs = [done[f"{r['order']['test_id']}|C1"]["total"] - done[f"{r['order']['test_id']}|C0"]["total"] for r in intent]
    levels = {c: dict(Counter(done[f"{r['order']['test_id']}|{c}"]["level"] for r in results)) for c in ("C0", "C1")}
    enough = {c: sum(1 for r in results if done[f"{r['order']['test_id']}|{c}"]["level"] in ("충분함", "완벽"))
              for c in ("C0", "C1")}
    return {"intent_orders": len(intent), "mean_score": mean, "mean_diff": round(sum(diffs) / max(1, len(diffs)), 2),
            "p_wilcoxon": round(wilcoxon_p(diffs), 4), "levels": levels, "enough_or_better": enough, "n": len(results)}


def human_html(results: list[dict], done: dict, seed: int) -> str:
    import html
    import random

    esc = lambda x: html.escape(str(x))  # noqa: E731
    by_id = {r["order"]["test_id"]: r for r in results}
    pool = sorted(k for k, v in done.items() if v["asked"])
    pick = random.Random(seed + 1).sample(pool, min(20, len(pool)))
    secs = []
    for n, key in enumerate(pick, start=1):
        g = done[key]
        o = by_id[g["test_id"]]["order"]
        rows = ""
        for k in g["asked"]:
            opts = "".join(f"<option value='{v}'>{v}</option>" for v in ("", "2", "1", "0"))
            rows += (f"<tr><td>{k}</td><td>{esc(o['answer'][k])}</td><td>{esc(g['out'][k])}</td>"
                     f"<td><select data-key='{esc(key)}' data-field='{k}'>{opts}</select></td></tr>")
        secs.append(f"<section><h3>{n}. {esc(key.split('|')[0])}</h3><p class='s'>{esc(', '.join(i['name'] for i in o['items_raw']))}</p>"
                    f"<table><tr><th>칸</th><th>정답</th><th>출력</th><th>점수</th></tr>{rows}</table></section>")
    script = ("<script>function dump(){const o={};document.querySelectorAll('select').forEach(s=>{if(!s.value)return;"
              "(o[s.dataset.key]=o[s.dataset.key]||{})[s.dataset.field]=+s.value;});"
              "document.getElementById('out').value=JSON.stringify(o);}</script>")
    style = ("body{font-family:sans-serif;max-width:1000px;margin:24px auto;color:#111;background:#fff}table{border-collapse:collapse;"
             "font-size:13px;width:100%}td,th{border:1px solid #ccc;padding:4px 8px;text-align:left}.s{color:#555;font-size:12px}"
             "section{border-top:1px solid #ddd;padding:8px 0}textarea{width:100%;height:120px}")
    rule = ("<p>2 = 정답과 같은 뜻 · 1 = 방향은 맞지만 덜 구체적이거나 일부만 · 0 = 다른 뜻. 조건(C0/C1)은 가려져 있음. "
            "다 고른 뒤 맨 아래 버튼을 누르고 나온 글을 그대로 붙여 주면 일치도를 계산한다.</p>")
    return (f"<!DOCTYPE html><meta charset='utf-8'><title>사람 채점 20</title><style>{style}</style>{script}"
            f"<h1>사람 채점 20개</h1>{rule}{''.join(secs)}<p><button onclick='dump()'>결과 만들기</button></p>"
            f"<textarea id='out'></textarea>")


def run_agree(grades_path: Path, human_path: Path) -> int:
    done = json.loads(grades_path.read_text(encoding="utf-8"))
    human = json.loads(human_path.read_text(encoding="utf-8"))
    pairs = [(v, done[k]["scores"][f]) for k, fs in human.items() for f, v in fs.items()]
    same = sum(1 for h, m in pairs if h == m)
    near = sum(1 for h, m in pairs if abs(h - m) <= 1)
    print(json.dumps({"fields": len(pairs), "exact": same, "exact_rate": round(same / max(1, len(pairs)), 3),
                      "within_1": near}, ensure_ascii=False))
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("command", choices=["s1", "sweep", "report", "run", "rescore", "trial", "kbcheck", "main", "grade", "agree"])
    p.add_argument("--label", default="r0", help="run: round name, output folder out/<label>")
    p.add_argument("--split", choices=["dev", "check", "all"], default="dev", help="run: which orders")
    p.add_argument("--only", help="run: comma-separated test ids, e.g. TUNE-07,TUNE-15 (overrides --split)")
    p.add_argument("--no-rerun", action="store_true", help="trial: do not run split orders again")
    p.add_argument("--human", type=Path, help="agree: pasted human scores (json)")
    p.add_argument("--orders", type=Path, default=TUNING / "orders.json")
    p.add_argument("--images", type=Path, default=TUNING / "images")
    p.add_argument("--s1", type=Path, default=TUNING / "s1_out.json")
    p.add_argument("--out", type=Path, default=TUNING / "out")
    a = p.parse_args(argv)
    if a.command == "s1":
        return run_s1(a.orders, a.images, a.s1)
    if a.command == "grade":
        return run_grade(a.out / a.label / "results.json", a.out / a.label)
    if a.command == "agree":
        return run_agree(a.out / a.label / "grades.json", a.human)
    if a.command == "main":
        only = {x.strip() for x in a.only.split(",")} if a.only else None
        return run_main(a.orders, a.s1, a.out / a.label, only, rerun=not a.no_rerun)
    if a.command == "kbcheck":
        return run_kbcheck(a.orders, a.s1, a.out)
    if a.command == "trial":
        return run_trial(a.orders, a.s1, a.out / a.label, rerun=not a.no_rerun)
    if a.command == "rescore":
        return rescore(a.orders, a.out / a.label)
    if a.command == "run":
        only = {x.strip() for x in a.only.split(",")} if a.only else None
        return run_round(a.orders, a.s1, a.out / a.label, a.split, only)
    if a.command == "report":
        return run_report(a.orders, a.s1, a.out)
    return run_sweep(a.orders, a.s1, a.out)


if __name__ == "__main__":
    raise SystemExit(main())
