"""Build a Hub installation from the demo home's delegated devices."""

from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path

HUB_BASE = Path(__file__).resolve().parents[1] / "installation.example.json"

OFF = {"fixed": {"power": False}}
# (device type, cmd) -> mapping onto a property the Simulator's house already draws
SIM_MAPPINGS = {
    (device_type, "temperature"): {"properties": {"celsius": "target_temp"}}
    for device_type in ("air_conditioner", "boiler")
}


def _binding(cmd: dict) -> object:
    """Hub mapping for a command the example installation has no binding for (hub config.check_mapping):
    no value -> a fixed property (`off` -> power false), text -> one property, fields -> one property each."""
    schema = cmd.get("value_schema")
    if schema is None:
        return OFF if cmd["cmd"] == "off" else {"fixed": {cmd["cmd"]: True}}
    if schema == "text":
        return cmd["cmd"]
    return {"properties": {name: name for name in schema}}


def _fits(mapping: object, schema: object) -> bool:
    """The hub's own check (hub/spira_hub/config.py check_mapping): does this mapping cover the value schema?"""
    if isinstance(mapping, str):
        return bool(mapping) and schema is not None
    if not isinstance(mapping, dict) or len(mapping) != 1:
        return False
    if "fixed" in mapping:
        return schema is None
    props = mapping.get("properties")
    return isinstance(props, dict) and isinstance(schema, dict) and props.keys() == schema.keys()


def build_installation(devices: dict) -> dict:
    """Same ids, rooms, commands and revision as the demo home; `substrate` virtual (the Simulator's devices are,
    and the hub refuses a physical device it has no driver for). Bindings: `hub/installation.example.json` where it
    has one for that command, else derived from the command (`_binding`)."""
    base = json.loads(HUB_BASE.read_text(encoding="utf-8"))
    bindings = {}
    body = deepcopy(devices)
    body.setdefault("updated_at", "2026-10-01T10:00:00+09:00")
    for d in body["devices"]:
        d["substrate"] = "virtual"
        known = base["bindings"].get(d["id"], {})
        commands = {}
        for c in d["commands"]:
            mapping = known.get("commands", {}).get(c["cmd"])
            commands[c["cmd"]] = mapping if _fits(mapping, c.get("value_schema")) else _binding(c)
        for c in d["commands"]:
            if (d["type"], c["cmd"]) in SIM_MAPPINGS and c["cmd"] not in known.get("commands", {}):
                commands[c["cmd"]] = SIM_MAPPINGS[(d["type"], c["cmd"])]
        if d["type"] == "styler":                              # the Simulator's styler takes {"course": …}
            commands["set_course_standby"] = "course_standby"
        bindings[d["id"]] = {"target": known.get("target", f"mqtt:{d['id']}"), "commands": commands}
    return {"devices": body, "bindings": bindings, "home_signals": base["home_signals"]}
