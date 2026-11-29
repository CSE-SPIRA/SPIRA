"""Tuning tools for the KB RAG evaluation (eval/tuning, evaluation plan "준비. 튜닝").

    cd server
    python scripts/tune.py s1                 images/TUNE-*.png -> S1 once -> eval/tuning/s1_out.json
    python scripts/tune.py sweep              s1_out.json -> one KB search per order -> grid -> eval/tuning/out/
    python scripts/tune.py report             s1_out.json -> KB block per order (C1, C2) -> eval/tuning/out/report.html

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


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("command", choices=["s1", "sweep", "report"])
    p.add_argument("--orders", type=Path, default=TUNING / "orders.json")
    p.add_argument("--images", type=Path, default=TUNING / "images")
    p.add_argument("--s1", type=Path, default=TUNING / "s1_out.json")
    p.add_argument("--out", type=Path, default=TUNING / "out")
    a = p.parse_args(argv)
    if a.command == "s1":
        return run_s1(a.orders, a.images, a.s1)
    if a.command == "report":
        return run_report(a.orders, a.s1, a.out)
    return run_sweep(a.orders, a.s1, a.out)


if __name__ == "__main__":
    raise SystemExit(main())
