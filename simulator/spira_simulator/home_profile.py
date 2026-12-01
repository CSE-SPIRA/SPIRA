"""Build a virtual World profile from the live demo home's inventory."""

from __future__ import annotations

import json
import re
from pathlib import Path

from .design_vocabulary import ROOM_NAMES

_BASE_PROFILE = Path(__file__).resolve().parent / "profiles" / "ep_9031.json"
_LOCAL_CYCLE_SECONDS = {"styler": 1800, "washer": 3600, "dishwasher": 3600, "rice_cooker": 1800}
# Job times run on the wall clock while the story clock jumps; a demo walks the whole day in a few minutes,
# so the robot cleaner finishes in seconds (it is seen sweeping, then done by the record).
_DEMO_CLEANER_SECONDS = 5


def _add_local_cycle(device: dict, duration: int) -> None:
    device["job"] = {"duration_seconds": duration}
    if "start" not in device.get("prohibited_properties", []):
        device.setdefault("prohibited_properties", []).append("start")
    for name, initial, schema in (
        ("in_use", False, {"type": "boolean"}),
        ("job_status", "idle", {"enum": ["idle", "running", "completed", "stopped"]}),
    ):
        device["properties"][name] = {
            "initial": initial, "schema": schema, "hub_write": False, "local_write": False,
        }


# Simulator room codes (demo-shell/design/vocabulary.json "rooms").
ROOMS = {"현관": "entrance", "거실": "living_room", "주방": "kitchen", "침실": "bedroom",
         "드레스룸": "dressing_room", "다용도실": "utility", "안방": "main_bedroom", "세탁실": "laundry"}


def scene_zone(room: str) -> str:
    """Find the scene zone for a profile room code."""
    zone = ROOMS.get(room, room)
    return zone if re.fullmatch(r"[a-z][a-z0-9_]*", zone) else f"room_{zone.encode().hex()}"


def _field_schema(rule: dict) -> tuple[dict, object]:
    """(JSON schema, initial) for one value field of a device command (`enum` or `range`, with `default`)."""
    if "enum" in rule:
        return {"enum": list(rule["enum"])}, rule.get("default", rule["enum"][0])
    lo, hi = rule["range"]
    kind = "integer" if all(isinstance(x, int) for x in (lo, hi)) else "number"
    return {"type": kind, "minimum": lo, "maximum": hi}, rule.get("default", lo)


def _widen(prop: dict, value_schema: dict) -> None:
    """A Simulator property that takes the command's whole value object (string mapping) also takes the fields the
    demo home adds: the object branch sharing a field with the command gets every field, all required."""
    fields = {name: _field_schema(rule)[0] for name, rule in value_schema.items()}
    schema = prop["schema"]
    kind = schema.get("type")
    branches = [schema] if kind == "object" or (isinstance(kind, list) and "object" in kind) else [
        b for b in schema.get("anyOf", []) + schema.get("oneOf", []) if b.get("type") == "object"]
    for branch in branches:
        if set(branch.get("properties", {})) & set(fields):
            branch["properties"] = {**branch.get("properties", {}), **fields}
            branch["required"] = sorted(set(branch.get("required", [])) | set(fields))


def _properties(device: dict, bindings: dict) -> dict:
    """Simulator properties that accept every value the hub's mappings for this device can write."""
    props: dict = {}
    for cmd in device["commands"]:
        mapping, schema = bindings[cmd["cmd"]], cmd.get("value_schema")
        if isinstance(mapping, str):
            if mapping != "course_standby":                    # the styler's own object property stays
                props.setdefault(mapping, {"initial": "", "schema": {"type": "string"}})
        elif "fixed" in mapping:
            for name, value in mapping["fixed"].items():
                props.setdefault(name, {"initial": not value if isinstance(value, bool) else value,
                                        "schema": {"type": "boolean"} if isinstance(value, bool) else {}})
        else:
            for field, prop in mapping["properties"].items():
                sch, initial = _field_schema(schema[field])
                if device["type"] == "speaker" and cmd["cmd"] == "volume" and sch.get("type") == "integer":
                    sch["type"] = "number"
                props.setdefault(prop, {"initial": initial, "schema": sch})
    return props


def build_profile(devices: dict, household_id: str, bindings: dict) -> dict:
    """Build the live profile using the inventory's zones and Hub command mappings.

    Devices from the base profile without an inventory entry stay available.
    """
    out = json.loads(_BASE_PROFILE.read_text(encoding="utf-8"))
    out["household_id"] = household_id
    by_id = {dev["logical_id"]: dev for dev in out["devices"]}
    for d in devices["devices"]:
        need = _properties(d, bindings[d["id"]]["commands"])
        room = scene_zone(d["room"])
        dev = by_id.get(d["id"])
        if dev is None:
            dev = {"target": bindings[d["id"]]["target"], "logical_id": d["id"], "device_type": d["type"],
                   "room": room,
                   "label": d.get("label"), "substrate": "virtual", "available": True,
                   "local_operation_reporting": False, "commands": [], "properties": {}}
            out["devices"].append(dev)
        dev["room"] = room
        if d["room"] != ROOM_NAMES.get(room, room):
            dev["room_label"] = d["room"]
        else:
            dev.pop("room_label", None)
        for name, prop in need.items():
            old = dev["properties"].get(name)
            if old is None:
                dev["properties"][name] = prop
            elif "enum" in prop["schema"]:                      # widen to the demo home's values
                old["schema"]["enum"] = prop["schema"]["enum"]
                if old["initial"] not in prop["schema"]["enum"]:
                    old["initial"] = prop["initial"]
        for c in d["commands"]:
            mapping = bindings[d["id"]]["commands"][c["cmd"]]
            if isinstance(mapping, str) and isinstance(c.get("value_schema"), dict) and mapping in dev["properties"]:
                _widen(dev["properties"][mapping], c["value_schema"])
        dev["commands"] = [c["cmd"] for c in d["commands"]]
        if d["type"] in _LOCAL_CYCLE_SECONDS and "start" in d.get("never", []) and not dev.get("job"):
            _add_local_cycle(dev, _LOCAL_CYCLE_SECONDS[d["type"]])
        if d["type"] == "cleaner" and dev.get("job"):
            dev["job"]["duration_seconds"] = _DEMO_CLEANER_SECONDS
    return out
