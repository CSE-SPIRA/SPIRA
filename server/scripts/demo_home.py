"""Demo home: write the fake home (dev/home.yaml) into the server DB and give the demo stack its keys.

    cd server
    python scripts/demo_home.py --home dev/home.yaml
    source out/demo.env

Run before `scripts/demo-up --server` (repository root). Park replays and judged runs before the household is deleted
and written again. The hub key stays when the household already exists, so a running hub keeps working.
`--new-key` makes a new one. With DEMO_MODE=1 the demo page's "새로 시작" does the same through the server.
The calendar is relative to now (`+2d 14:00`) and tagged by the server LLM, as in a dry run.
out/demo.env (mode 600, never committed) holds SPIRA_HOUSEHOLD_ID, SPIRA_HUB_KEY and SPIRA_APP_TOKEN; written only
when a key is made (the key is shown nowhere else). The keys are not printed.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

SERVER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVER))


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--home", required=True, type=Path, help="fake home yaml (dev/home.example.yaml)")
    p.add_argument("--household", help="household id instead of the one in the yaml (h_ + lowercase/digits)")
    p.add_argument("--out", type=Path, default=SERVER / "out" / "demo.env")
    p.add_argument("--new-key", action="store_true", help="make a new hub key (the hub must be restarted)")
    args = p.parse_args(argv)

    from alembic import command
    from alembic.config import Config

    from spira_server import clock
    from spira_server.api.auth import new_hub_key
    from spira_server.dev.seed import (
        HomeError,
        existing_hub_key_hash,
        is_run_log,
        load_home,
        park_replays,
        park_runs,
        seed,
    )
    from spira_server.settings import get_settings

    settings = get_settings()
    cfg = Config(str(SERVER / "alembic.ini"))
    cfg.set_main_option("script_location", str(SERVER / "migrations"))
    command.upgrade(cfg, "head")

    now = clock.now()
    try:
        home = load_home(args.home, now)
    except HomeError as e:
        print(f"home.yaml: {e}", file=sys.stderr)
        return 2
    if args.household:
        home.household_id = args.household
        home.devices["household_id"] = args.household
    if is_run_log(home.household_id):
        print("A demo run log cannot be reset.", file=sys.stderr)
        return 2
    kept = None if args.new_key else existing_hub_key_hash(home.household_id)
    key, digest = (None, kept) if kept else new_hub_key()
    parked = park_replays(home.household_id)
    logged = park_runs(home.household_id)
    written = seed(home, now, hub_key_hash=digest)
    if written["calendar"] and not written["calendar_tagged"]:
        print("calendar was stored but not tagged (LLM call failed): S3 will see no events", file=sys.stderr)

    if key is not None:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(args.out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(f"export SPIRA_HOUSEHOLD_ID={home.household_id}\n")
            f.write(f"export SPIRA_HUB_KEY={key}\n")
            f.write(f"export SPIRA_APP_TOKEN={settings.app_demo_token}\n")
    print(f"demo home {home.household_id}: {written['devices']} devices, {written['calendar']} calendar events "
          f"(tagged: {written['calendar_tagged']}), {written['past_orders']} past orders, "
          f"{len(parked)} replays kept, {len(logged)} runs logged, now={clock.iso(now)}")
    if key is not None:
        print(f"keys -> {args.out} (source it before scripts/demo-up)")
    elif args.out.exists():
        print(f"hub key kept; {args.out} unchanged")
    else:
        print(f"hub key kept, but {args.out} is missing: run again with --new-key (then restart the hub)", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
