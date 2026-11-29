"""Tuning tools for the KB RAG evaluation (eval/tuning, evaluation plan "준비. 튜닝").

    cd server
    python scripts/tune.py s1                 images/TUNE-*.png -> S1 once -> eval/tuning/s1_out.json
    python scripts/tune.py sweep              s1_out.json -> one KB search per order -> grid -> eval/tuning/out/
    python scripts/tune.py report             s1_out.json -> KB block per order (C1, C2) -> eval/tuning/out/report.html
    python scripts/tune.py run --label r1     S2 -> S3 (C1, C2) -> S4 (C2) per order -> eval/tuning/out/r1/
    python scripts/tune.py run --label r2a --only TUNE-07,TUNE-04   only these orders
    python scripts/tune.py rescore --label r0 re-check out/r0/results.json against the current answers (no LLM)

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


def seed_order(o: dict, rows: list[dict], k: int) -> tuple[str, object]:
    from spira_server import clock
    from spira_server.db.engine import session_scope
    from spira_server.db.models import CalendarEvent, Episode, OrderItem
    from spira_server.dev.seed import Home, seed, when

    now = clock.parse(o["shared_at"])
    hid, eid = f"h_tune{k:02d}", f"ep_tune{k:02d}"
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


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("command", choices=["s1", "sweep", "report", "run", "rescore"])
    p.add_argument("--label", default="r0", help="run: round name, output folder out/<label>")
    p.add_argument("--split", choices=["dev", "check", "all"], default="dev", help="run: which orders")
    p.add_argument("--only", help="run: comma-separated test ids, e.g. TUNE-07,TUNE-15 (overrides --split)")
    p.add_argument("--orders", type=Path, default=TUNING / "orders.json")
    p.add_argument("--images", type=Path, default=TUNING / "images")
    p.add_argument("--s1", type=Path, default=TUNING / "s1_out.json")
    p.add_argument("--out", type=Path, default=TUNING / "out")
    a = p.parse_args(argv)
    if a.command == "s1":
        return run_s1(a.orders, a.images, a.s1)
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
