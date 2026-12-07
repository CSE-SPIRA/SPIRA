"""Presentation data and device controls for the Simulator's household pages."""

import json
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from math import ceil

from pydantic import HttpUrl, ValidationError
from spira_contracts.plan import Plan

from .design_vocabulary import DEVICE_NAMES, ROOM_NAMES, STATE_WORDS
from .home_profile import scene_zone
from .profile import Device
from .world import PEOPLE, SEOUL, World

SCENES = {
    scene: STATE_WORDS[f"scene_{scene}"] for scene in ("kids_party", "party", "calm", "cinema")
}
PLAYLISTS = {"calm": "잔잔한 음악", "party": "파티 음악", "family": "가족 모임 음악"}
PURIFIER_MODES = {"auto": "자동", "turbo": "터보", "sleep": "취침", "deodorize": "탈취"}
AIRCON_MODES = {
    "off": STATE_WORDS["off"], "cool": "냉방", "dry": "제습", "heat": STATE_WORDS["heat"],
    "auto": "자동", "air_clean": "공기청정",
}
BOILER_MODES = {mode: STATE_WORDS[mode] for mode in ("heat", "away", "off")}
STYLER_COURSES = {"standard": "표준", "wool_care": "울케어"}
DEVICE_FALLBACK_NAMES = {"washer": "세탁기", "dishwasher": "식기세척기", "rice_cooker": "밥솥"}
WIND_LEVELS = {"auto": "자동", "low": "약", "mid": "중", "high": "강"}
COOK_MODES = {"convection": "열풍", "air_fry": "에어프라이", "grill": "그릴", "bake": "베이크"}
COMMAND_NAMES = {
    "clean": "청소",
    "color": "조명 색상 변경",
    "color_temp": "색온도 변경",
    "play_mood": "분위기 화면",
    "off": "끄기",
    "child_lock": STATE_WORDS["locked"],
    "set_cook_standby": "굽기 설정 대기",
    "show_notice": STATE_WORDS["notice"],
    "play": "음악 재생",
    "stop": "정지",
    "mode": "운전 모드 변경",
    "set_course_standby": "코스 설정 대기",
}
TRIGGER_NAMES = {
    "package.brought_in": "택배를 들이면",
    "guest_arrived": "손님 오면",
    "event_end": "행사가 끝나면",
}
LIGHT_HUE_RANGES = (
    (15, "light_pink"),
    (45, "light_orange"),
    (70, "light_yellow"),
    (165, "light_green"),
    (255, "light_blue"),
    (315, "light_purple"),
    (360, "light_pink"),
)
RESTORE_NAMES = {
    "restored": "되돌림",
    "not_needed": "되돌릴 값 없음",
    "skipped_user_changed": "바뀐 값 유지",
    "failed": "되돌리기 실패",
    "unknown": "되돌림 확인 불가",
    "withheld_end_not_observed": "종료 미관찰로 잠금·차단 유지",
}
SUBSTRATE_NAMES = {
    "virtual": STATE_WORDS["virtual"],
    "physical": f'{STATE_WORDS["physical"]} · 미검증',
}
OBSERVATION_NAMES = {
    "stale": "오래된 관찰값",
    "missing": "관찰값 누락",
    "unavailable": "관찰 불가",
}
ENTRANCE_EVENTS = {
    "camera.package_removed": ("package", "택배 들임"),
    "doorbell.pressed": ("bell", "초인종 울림"),
    "door_lock.opened": ("door", "문 열림 감지"),
    "presence.room_occupied": ("presence", "손님 있음"),
    "presence.room_empty": ("empty", "손님 나감"),
}


def peer_viewers(setting: str) -> list[tuple[str, str]]:
    peers = []
    for entry in setting.split(","):
        name, _, url = entry.partition("=")
        if not name.strip():
            continue
        try:
            address = HttpUrl(url.strip())
        except ValidationError:
            continue
        if address.username is None and address.password is None:
            peers.append((name.strip(), str(address)))
    return peers


def display_time(at: str | datetime) -> str:
    try:
        instant = datetime.fromisoformat(at) if isinstance(at, str) else at
        local = instant.astimezone(SEOUL)
    except ValueError:
        return "시각 확인 불가"
    return f"{'월화수목금토일'[local.weekday()]} {local:%H:%M}"


def guest_window_text(window: dict) -> str:
    return "–".join(
        datetime.fromisoformat(window[bound]).astimezone(SEOUL).strftime("%H:%M")
        for bound in ("from", "to")
    )


def guest_window_status(world: World, windows: list[dict]) -> dict[str, str]:
    if not windows:
        return {"label": "", "detail": ""}

    window = windows[-1]
    label = f"손님 맞이 {guest_window_text(window)}"
    closes = datetime.fromisoformat(window["to"])
    if world.clock() <= closes:
        return {"label": label, "detail": STATE_WORDS["guest_window_explanation"]}

    opens = datetime.fromisoformat(window["from"])
    signals = {
        (signal.target, signal.event_type)
        for signal in world.profile.home_signals.get("guests_arrive", ())
    }
    with world.store.lock:
        facts = world.store.home_truth(tuple({event_type for _, event_type in signals}))
    arrived = any(
        (fact["target"], fact["event_type"]) in signals
        and opens <= datetime.fromisoformat(fact["occurred_at"]) <= closes
        for fact in facts
    )
    return {"label": label, "detail": "" if arrived else STATE_WORDS["guest_window_passed"]}


def home_event_observation(fact: dict) -> dict:
    occurred_at = fact["occurred_at"]
    _, observation = ENTRANCE_EVENTS.get(
        fact["event_type"], (None, "집에서 변화를 감지했어요")
    )
    return {"at": display_time(occurred_at), "occurred_at": occurred_at, "observation": observation}


def home_event_controls(world: World) -> list[dict]:
    controls = {}
    actions_by_signal = defaultdict(list)
    for action, signals in world.profile.home_signals.items():
        label = world.profile.home_action_labels.get(action)
        if label and signals:
            controls[action] = {"action": action, "label": label}
            for signal in signals:
                actions_by_signal[signal.target, signal.event_type].append(action)
    if not controls:
        return []

    event_types = tuple({event_type for _, event_type in actions_by_signal})
    with world.store.lock:
        facts = world.store.home_truth(event_types)
    for fact in facts:
        event_type = fact["event_type"]
        for action in actions_by_signal.get((fact["target"], event_type), ()):
            controls[action].update(home_event_observation(fact))
    return list(controls.values())


def device_name(device: Device) -> str:
    name = DEVICE_NAMES.get(device.device_type) or DEVICE_FALLBACK_NAMES.get(device.device_type)
    if device.label and (name or any("가" <= char <= "힣" for char in device.label)):
        return {
            "Kettle plug": "포트 플러그",
            "Virtual light panel": DEVICE_NAMES["light"],
            "ThinQ ON 스피커": DEVICE_NAMES["speaker"],
        }.get(device.label, device.label)
    return name or "가전 기기"


def number_text(value: int | float) -> str:
    return str(value).removesuffix(".0")


def household_content(tile: dict, *, household_light: bool = False) -> str | None:
    values = tile["values"]
    if not values:
        return None
    match tile["device_type"]:
        case "light":
            color = values.get("color") or {}
            if values.get("power") is False:
                return STATE_WORDS["off"]
            brightness = tile.get("display_brightness", color.get("brightness", values.get("percent")))
            brightness_text = f"밝기 {number_text(brightness)}%" if "percent" in values and brightness is not None else None
            if "kelvin" in color:
                color_text = planned_action("color_temp", color)[0] if household_light else f"{number_text(color['kelvin'])}K"
                return " · ".join(filter(None, [color_text, brightness_text]))
            if all(key in color for key in ("hue", "saturation", "brightness")):
                return " · ".join(filter(None, [planned_action("color", color)[0], brightness_text]))
            return brightness_text
        case "display":
            if values.get("power") is False:
                return STATE_WORDS["off"]
            if wallpaper := values.get("ai_wallpaper"):
                return f"배경화면 · {wallpaper}"
            scene = values.get("play_mood")
            return SCENES.get(scene.get("scene"), "화면 켜짐") if scene else STATE_WORDS["off"]
        case "oven":
            preset = values.get("preset") or {}
            content = [f"{number_text(preset['temp_c'])}°"] if preset else []
            mode = [COOK_MODES[preset["cook_mode"]]] if preset.get("cook_mode") in COOK_MODES else []
            match values.get("job_status"):
                case "running":
                    remaining = tile.get("job_remaining_seconds")
                    if remaining is not None:
                        minutes = max(0, ceil(remaining / 60))
                        content.append(f"{minutes}분 남음")
                    return " · ".join([*content, *mode, "굽는 중"])
                case "completed":
                    return "다 구움"
                case "stopped":
                    return "굽기 중지"
            if content:
                return " · ".join([*content, f"{number_text(preset['minutes'])}분", *mode, "대기"])
            return STATE_WORDS["off"]
        case "fridge":
            notice = values.get("show_notice")
            if values.get("super_freeze"):
                return f"{notice} · 급속 냉동" if notice else "급속 냉동"
            return notice or STATE_WORDS["normal_screen"]
        case "cleaner":
            status = {
                "running": STATE_WORDS["cleaning"],
                "completed": STATE_WORDS["cleaned"],
                "stopped": STATE_WORDS["cleaning_stopped"],
                "idle": STATE_WORDS["idle"],
            }.get(values.get("job_status"))
            clean = values.get("clean") or {}
            if status and clean.get("mode") in ("일반", "집중"):
                room = ROOM_NAMES.get(clean.get("room"), clean.get("room"))
                return " · ".join(filter(None, [status, room, clean["mode"]]))
            return status
        case "cooktop":
            if values.get("in_use"):
                return "사용 중"
            if "child_lock" in values:
                return STATE_WORDS["locked"] if values["child_lock"] else STATE_WORDS["unlocked"]
        case "speaker":
            play = values.get("play") or {}
            music = values.get("play_music") or play.get("playlist")
            volume = values.get("percent", play.get("volume"))
            if music and values.get("power") is not False:
                return " · ".join(filter(None, [
                    PLAYLISTS.get(music, music), f"볼륨 {number_text(volume)}" if volume is not None else "",
                ]))
            return "정지"
        case "purifier":
            if values.get("power") is False:
                return STATE_WORDS["off"]
            mode = PURIFIER_MODES.get(values.get("mode"))
            wind = WIND_LEVELS.get(values.get("level"))
            return " · ".join(filter(None, [mode, f"바람 {wind}" if wind else None])) or None
        case "air_conditioner":
            mode = AIRCON_MODES.get(values.get("mode"))
            if values.get("mode") in (None, "off"):
                return mode
            temp = values.get("target_temp", values.get("celsius"))
            wind = WIND_LEVELS.get(values.get("level"))
            power_save = {True: "절전", False: "절전 꺼짐"}.get(values.get("power_save"))
            return " · ".join(filter(None, [
                mode, f"{number_text(temp)}℃" if temp is not None else None,
                f"바람 {wind}" if wind else None, power_save,
            ]))
        case "boiler":
            mode = values.get("mode")
            label = BOILER_MODES.get(mode)
            temp = values.get("target_temp")
            return f"{label} · {number_text(temp)}℃" if mode == "heat" and temp is not None else label
        case "styler" | "washer" | "dishwasher" | "rice_cooker":
            preset = values.get("course_standby") or {}
            course = values.get("course") or preset.get("course") or values.get("menu")
            status = {"running": "작동 중", "completed": "완료", "stopped": "중지"}.get(values.get("job_status"))
            if not course:
                return status or "대기 설정 없음"
            name = STYLER_COURSES.get(course, course)
            timing = None
            if hours := values.get("start_in_hours"):
                timing = f"{number_text(hours)}시간 후 시작"
            elif hours := values.get("finish_in_hours", preset.get("finish_in_hours")):
                timing = f"{number_text(hours)}시간 후 완료"
            return " · ".join(filter(None, [f"{name} 코스", timing if status else None, status or timing or "대기"]))
    if "power" in values:
        return STATE_WORDS["on"] if values["power"] else STATE_WORDS["off"]
    return None


def journal_content(device_type: str, fact: dict, side: str) -> str:
    values = fact.get(side) or {}
    reading = {"device_type": device_type, "values": values}
    brightness = fact.get(f"{side}_display_brightness")
    if brightness is not None:
        reading["display_brightness"] = brightness
    return household_content(reading, household_light=True) or ""


def latest_change(fact: dict) -> tuple[str, str] | None:
    if fact["actor"] == "spira":
        return "spira", "SPIRA"
    if fact["actor"] == "device_self":
        return None
    if fact["actor"] in PEOPLE and fact.get("actor_name"):
        path = {"device_panel": "기기 패널", "other_app": "가전 앱"}.get(
            fact.get("action_path")
        )
        name = fact["actor_name"]
        return "person", f"{name} · {path}" if path else name
    return "unknown", "누가 바꿨는지 모름"


def tiles(
    world: World, snapshot: dict, changes: dict | None = None, *, household_light: bool = False
) -> list[dict]:
    result = []
    for report in snapshot["devices"]:
        target = report["target"]
        device = world.devices[target]
        status = report["observation"]
        result.append(
            {
                "id": device.logical_id,
                "name": device_name(device),
                "type": device.device_type,
                "room": device.room,
                "room_label": device.room_label or ROOM_NAMES.get(device.room, device.room),
                "scene_zone": scene_zone(device.room),
                "content": household_content(report, household_light=household_light),
                "observation": status,
                "observation_label": OBSERVATION_NAMES.get(status),
                "observed_at": display_time(report["observed_at"]),
                "substrate": STATE_WORDS[device.substrate],
                "physical": device.substrate == "physical",
                "class_a": device.local_operation_reporting,
                "assumption": device.assumption,
                "change": (
                    changes.get(target)
                    if changes is not None and status == "current"
                    else None
                ),
            }
        )
    return result


PERSON_ACTION_DURATION = timedelta(seconds=6)


def guest_presence(
    facts: list[dict], arrivals: set[tuple[str, str]], departures: set[tuple[str, str]],
) -> dict | None:
    guests = None
    for fact in facts:
        signal = (fact["target"], fact["event_type"])
        if signal in departures or fact["event_type"] == "presence.room_empty":
            guests = None
        elif signal in arrivals:
            at = fact["occurred_at"]
            if guests is None or guests["at"] != at:
                guests = {"at": at, "count": 3}
            payload = fact["after"]
            count = payload.get("count", payload.get("guest_count"))
            if type(count) is int and count >= 0:
                guests["count"] = count
    return guests


def changed_device(fact: dict) -> bool:
    return (fact["logical_id"] is not None and not fact["event_type"].endswith(".availability")
            and (fact["before"] != fact["after"] or fact.get("display_brightness_changed")
                 or fact["event_type"].endswith(".started")))


def observe_viewer_episode(world: World, plans: list[Plan]) -> None:
    with world.store.transaction():
        episode = json.loads(world.store.control("viewer_episode") or "{}")
        seen = set(episode.get("seen", []))
        starts = {}
        for plan in plans:
            if plan.plan_id not in seen:
                at = datetime.fromisoformat(plan.sent_at)
                starts[plan.plan_id] = min(at, starts.get(plan.plan_id, at))
        if starts:
            latest = max(starts, key=starts.__getitem__)
            # A new share can rewind story time. Keep prior observations behind
            # the last known journal position as well as using the plan's time.
            episode = {"id": latest, "at": starts[latest].isoformat(),
                       "seen": sorted(seen | starts.keys()), "after": episode.get("through", 0)}
        if episode and episode.get("through") != world.store.revision:
            episode["through"] = world.store.revision
            world.store.save_control("viewer_episode", json.dumps(episode))


def episode_changes(world: World, arrivals: set, departures: set) -> dict:
    episode = json.loads(world.store.control("viewer_episode") or "{}")
    start = datetime.fromisoformat(episode["at"]) if episode else None
    entries = []
    for fact in world.store.truth(episode.get("after", 0)):
        occurred = datetime.fromisoformat(fact["occurred_at"])
        if start is not None and occurred < start:
            continue
        order = fact["sequence"]
        at = occurred.astimezone(SEOUL).strftime("%H:%M")
        if fact["logical_id"] is None:
            if entry := entrance_reading(fact, arrivals, departures):
                entries.append({"id": "entrance", "order": order, "at": at, "after": entry["label"]})
        elif fact["target"] in world.devices and changed_device(fact):
            kind = world.devices[fact["target"]].device_type
            entry = {"id": fact["logical_id"], "order": order, "at": at,
                     "before": journal_content(kind, fact, "before"),
                     "after": journal_content(kind, fact, "after")}
            if kind == "light":
                for side in ("before", "after"):
                    kelvin = ((fact[side] or {}).get("color") or {}).get("kelvin")
                    if kelvin is not None:
                        entry[f"{side}Kelvin"] = kelvin
            elif kind == "fridge":
                for side in ("before", "after"):
                    if notice := (fact[side] or {}).get("show_notice"):
                        entry[f"{side}Notice"] = notice
            entries.append(entry)
    return {"episode": episode.get("id"), "entries": entries}


def entrance_roles(world: World) -> tuple[set, set]:
    signals = world.profile.home_signals
    arrivals = {(fact.target, fact.event_type) for fact in signals.get("guests_arrive", ())}
    departures = {
        (fact.target, fact.event_type)
        for action in ("event_end", "guests_depart")
        for fact in signals.get(action, ())
    }
    return arrivals, departures


def entrance_reading(fact: dict, arrivals: set, departures: set) -> dict | None:
    kind = fact["event_type"]
    signal = (fact["target"], kind)
    if kind in ENTRANCE_EVENTS:
        sensor, label = ENTRANCE_EVENTS[kind]
    elif signal in arrivals:
        sensor, label = "presence", "손님 도착"
    elif signal in departures:
        sensor, label = "empty", "손님 나감"
    else:
        return None
    at = fact["occurred_at"]
    return {"signal": sensor, "label": label, "order": fact["sequence"],
            "at": display_time(at), "occurred_at": at}


def replay_reading(device_type: str, fact: dict, side: str) -> dict:
    available = fact.get(f"{side}_available", True)
    values = (fact.get(side) or {}) if available else {}
    return {
        "values": values,
        "observation": "current" if values else "missing" if available else "unavailable",
        "content": journal_content(device_type, fact, side) if values else "",
        "display_brightness": fact.get(f"{side}_display_brightness") if values else None,
    }


def viewer_replay(world: World, epoch: str, boundary: datetime, *, story: bool = False) -> dict:
    """Reconstruct the World at S5 and project subsequent observations in sequence."""
    with world.store.lock:
        if epoch != world.epoch:
            raise ValueError("World changed")
        snapshot = world.snapshot(for_display=True)
        facts = world.store.truth()
    if not story:
        # Rows from before the wall timestamp was recorded are usable as prior
        # state only when their position before the boundary can be established.
        first_timed = next((datetime.fromisoformat(fact["recorded_at"]) for fact in facts
                            if fact.get("recorded_at")), world.opened_at)
        if boundary < min(first_timed, world.opened_at) and any(not fact.get("recorded_at") for fact in facts):
            raise ValueError("The S5 boundary predates the journal's wall timestamps")
    time_key = "occurred_at" if story else "recorded_at"
    first = next((i for i, fact in enumerate(facts)
                  if fact.get(time_key) and datetime.fromisoformat(fact[time_key]) > boundary), len(facts))
    earlier, later = facts[:first], facts[first:]
    arrivals, departures = entrance_roles(world)
    home_before = [fact for fact in earlier if fact["logical_id"] is None]
    entrance = [entry for fact in home_before if (entry := entrance_reading(fact, arrivals, departures))]
    guests = guest_presence(home_before, arrivals, departures)
    baseline = {"entrance": entrance, "guests": guests,
                "has_entrance": bool(entrance or world.profile.home_signals)}
    upcoming = {}
    for fact in later:
        if fact["logical_id"]:
            upcoming.setdefault(fact["logical_id"], fact)
    devices = {}
    for tile, report in zip(tiles(world, snapshot, household_light=True), snapshot["devices"], strict=True):
        device_id = tile["id"]
        initial = {key: tile[key] for key in ("id", "name", "type", "room_label", "scene_zone", "content", "observation")}
        initial.update(values=report["values"], display_brightness=report.get("display_brightness"), job_id=report["job_id"])
        if fact := upcoming.get(device_id):
            initial.update(replay_reading(tile["type"], fact, "before"), job_id=None)
        devices[device_id] = initial
    baseline["devices"] = list(devices.values())

    steps = []
    start = None
    children = {person.name for person in world.profile.demo_people if person.role == "child"}
    for fact in later:
        if fact["logical_id"] is None:
            entry = entrance_reading(fact, arrivals, departures)
            if not entry:
                continue
            if entry["signal"] in {"presence", "empty"}:
                guests = guest_presence([fact], arrivals, departures)
            change = {"entrance": entry, "guests": guests}
        elif (changed_device(fact) or fact["event_type"].endswith(".availability")) and fact["logical_id"] in devices:
            device_id = fact["logical_id"]
            device_type = devices[device_id]["type"]
            person = latest_change(fact)
            change = {"device": {
                "id": device_id, **replay_reading(device_type, fact, "after"),
                "before_content": journal_content(device_type, fact, "before") if fact.get("before_available", True) else "",
                "job_id": fact.get("job_id"),
                "changed": changed_device(fact),
                "person": person[1] if person and person[0] == "person" else None,
                "figure": "child" if fact.get("actor_name") in children else "adult",
            }}
        else:
            continue
        at = datetime.fromisoformat(fact.get("recorded_at") or fact["occurred_at"])
        start = start or at
        offset = max(steps[-1]["offset_ms"] if steps else 0, round((at - start).total_seconds() * 1000))
        steps.append({**change, "sequence": fact["sequence"], "at": fact["occurred_at"], "offset_ms": offset})
    return {"baseline": baseline, "steps": steps}


def viewer_journal(world: World, after: int, epoch: str | None) -> dict:
    """Public household changes in World order, without private attribution."""
    signals = {
        (fact.target, fact.event_type): event
        for action, event in (("delivery", "package.brought_in"), ("guests_arrive", "guest_arrived"),
                              ("event_end", "event_end"), ("guests_depart", "event_end"))
        for fact in world.profile.home_signals.get(action, ())
    }
    events = {
        "camera.package_removed": "package.brought_in",
        "presence.room_occupied": "guest_arrived",
        "presence.room_empty": "event_end",
    }
    with world.store.lock:
        current_epoch = world.epoch
        revision = world.store.revision
        changes = []
        for fact in world.store.truth(after if epoch == current_epoch else 0):
            row = {"sequence": fact["sequence"], "at": fact["occurred_at"]}
            if fact["logical_id"] is None:
                event = events.get(fact["event_type"]) or signals.get((fact["target"], fact["event_type"]))
                # Some profile actions also ring the bell or open the door.
                # Only a package or presence sensor marks the corresponding story step.
                if event and fact["event_type"] not in {"doorbell.pressed", "door_lock.opened"}:
                    changes.append({**row, "event": event})
                continue
            if not changed_device(fact):
                continue
            changes.append({
                **row, "device": fact["logical_id"], "operation": fact.get("operation_id"),
                "values": fact["after"],
                **({"event": "person"} if fact["actor"] in PEOPLE else {}),
            })
        return {"world_epoch": current_epoch, "world_revision": revision, "changes": changes}


def viewer_world(world: World, *, history: bool = False) -> dict:
    home_signals = world.profile.home_signals
    arrivals, departures = entrance_roles(world)
    home_types = set(ENTRANCE_EVENTS) | {kind for _, kind in arrivals | departures}
    children = {person.name for person in world.profile.demo_people if person.role == "child"}
    with world.store.lock:
        now = world.clock()
        snapshot = world.snapshot(for_display=True)
        changes = {}
        latest = {}
        inset_people = {}
        person_actions = {}
        for fact in world.store.latest_truth():
            target = fact["target"]
            latest[target] = fact
            change = latest_change(fact)
            if change and change[0] == "person":
                inset_people[target] = change[1]
            if fact["actor"] == "device_self" and fact["event_type"].endswith(".completed"):
                fact = world.store.job_start(target, fact["job_id"]) or fact
                change = latest_change(fact)
            changes[target] = change
            if change and change[0] == "person":
                occurred_at = fact["occurred_at"]
                if timedelta(0) <= now - datetime.fromisoformat(occurred_at) < PERSON_ACTION_DURATION:
                    kind = "child" if fact["actor"] == "child" and fact["actor_name"] in children else "adult"
                    person_actions[target] = {"at": occurred_at, "figure": kind}
        home_truth = world.store.home_truth(tuple(home_types))
        timeline = episode_changes(world, arrivals, departures) if history else None
        notices = {
            report["target"]: world.store.fridge_notices(report["target"])
            for report in snapshot["devices"]
            if report["observation"] == "current" and report["values"].get("show_notice")
        }
    entrance = [entry for fact in home_truth if (entry := entrance_reading(fact, arrivals, departures))]
    devices = tiles(world, snapshot, changes, household_light=True)
    for device, report in zip(devices, snapshot["devices"], strict=True):
        configured = world.devices[report["target"]]
        device["changed"] = report["target"] in changes or any(
            key in report["values"] and report["values"][key] != prop.initial
            for key, prop in configured.properties.items()
        )
        device["observed_values"] = report["values"]
        device["display_brightness"] = report.get("display_brightness")
        if report["observation"] == "current":
            device["job_id"] = report["job_id"]
            if fact := latest.get(report["target"]):
                device["change_order"] = fact["sequence"]
                device["before_content"] = journal_content(device["type"], fact, "before")
                device["after_content"] = journal_content(device["type"], fact, "after")
                if device["type"] == "light" and fact.get("before_available", True):
                    device["before_kelvin"] = ((fact["before"] or {}).get("color") or {}).get("kelvin")
            device["inset_person"] = inset_people.get(report["target"])
            device["person_action"] = person_actions.get(report["target"])
        notice = report["values"].get("show_notice")
        if notice:
            device["notices"] = notices.get(report["target"]) or [notice]
    return {
        "world_epoch": snapshot["world_epoch"],
        "world_revision": snapshot["world_revision"],
        "clock": display_time(now),
        "clock_at": now.isoformat(),
        "tiles": devices,
        "entrance": entrance,
        "episode_changes": timeline,
        "has_entrance": bool(entrance) or any(
            fact.event_type in home_types for facts in home_signals.values() for fact in facts
        ),
        "guests": guest_presence(home_truth, arrivals, departures),
    }


def planned_action(command: str, value) -> tuple[str, str | None]:
    """Describe the target in household words, with optional light settings."""
    match command, value:
        case "clean", {"room": str(room)}:
            room_name = ROOM_NAMES.get(room, room if room in ROOM_NAMES.values() else None)
            if room_name:
                return f"{room_name} 청소", None
        case "play_mood", {"scene": str(scene)}:
            return SCENES.get(scene, COMMAND_NAMES[command]), None
        case "color", {
            "hue": (int() | float()) as hue,
            "saturation": (int() | float()) as saturation,
            "brightness": (int() | float()) as brightness,
        }:
            angle = hue % 360
            name = "light_white" if saturation == 0 else next(
                key for upper, key in LIGHT_HUE_RANGES if angle < upper
            )
            detail = (
                f"색조 {number_text(hue)}° · 채도 {number_text(saturation)}%"
                f" · 밝기 {number_text(brightness)}%"
            )
            return STATE_WORDS[name], detail
        case "color_temp", {"kelvin": (int() | float()) as kelvin}:
            name = "light_warm" if kelvin < 4000 else "light_white"
            return STATE_WORDS[name], f"{number_text(kelvin)}K"
        case "set_cook_standby", {"temp_c": (int() | float()) as degrees}:
            minutes = value.get("minutes")
            time = f" {number_text(minutes)}분" if isinstance(minutes, (int, float)) else ""
            return f"{number_text(degrees)}°{time} 굽기 대기", None
        case "play", {"playlist": str(playlist_code)}:
            playlist = PLAYLISTS.get(playlist_code, "음악 재생")
            volume = value.get("volume")
            if isinstance(volume, (int, float)):
                return f"{playlist} · 볼륨 {number_text(volume)}", None
            return playlist, None
        case "mode", {"mode": str(mode)}:
            label = PURIFIER_MODES.get(mode) or AIRCON_MODES.get(mode) or BOILER_MODES.get(mode, mode)
            return f"{label} 모드", None
        case "set_course_standby", {"course": str(course)}:
            return f"{STYLER_COURSES.get(course, course)} 코스 대기", None
        case "set_cook_standby", {"menu": str(menu)}:
            return f"{menu} 코스 대기", None
        case "brightness", {"percent": (int() | float()) as percent}:
            return f"밝기 {number_text(percent)}%", None
        case "volume", {"percent": (int() | float()) as percent}:
            return f"볼륨 {number_text(percent)}", None
        case "temperature", {"celsius": (int() | float()) as temp}:
            return f"{number_text(temp)}℃ 설정", None
        case "wind_strength", {"level": str(level)} if level in WIND_LEVELS:
            return f"바람 {WIND_LEVELS[level]}", None
        case "play_music", str(music):
            return f"{PLAYLISTS.get(music, music)} 재생", None
        case "ai_wallpaper", str(wallpaper):
            return "배경화면 켜기", wallpaper
        case "power_save", _:
            return "절전 켜기", None
        case "super_freeze", _:
            return "급속 냉동 켜기", None
    return COMMAND_NAMES.get(command, "기기 동작"), None


def viewer_plan(data: dict, device_names: dict) -> tuple[dict, list[dict]]:
    planned = defaultdict(dict)
    for row in data["preparation"] + data["notices"]:
        wait = row["wait"]
        action, detail = planned_action(row["command"], row.get("target_value"))
        label = TRIGGER_NAMES.get(wait) or display_time(wait)
        timed = wait not in TRIGGER_NAMES
        if window := row.get("window"):
            label = f"{label} · {guest_window_text(window)}"
        missed = row.get("missed", False)
        entry = planned[row["device"]].setdefault(
            (action, label, timed, missed),
            {
                "action": action,
                "wait": label,
                "timed": timed,
                "missed": missed,
                "details": [],
                "window_note": STATE_WORDS["guest_window_explanation"] if window else None,
            },
        )
        if detail and detail not in entry["details"]:
            entry["details"].append(detail)
    restores = [
        {
            "device": device_names.get(row["device"], "기기"),
            "outcome": RESTORE_NAMES[row["status"]],
            "substrate": SUBSTRATE_NAMES["physical"] if row["substrate"] == "physical" else None,
            "at": display_time(row["at"]),
            "occurred_at": row["at"],
            "pending": row.get("delivery") == "not_delivered",
        }
        for row in sorted(data["restores"], key=lambda row: datetime.fromisoformat(row["at"]), reverse=True)
    ]
    return {device: list(entries.values()) for device, entries in planned.items()}, restores


def house_observations(world: World, overlay: dict, *, history: bool = False) -> dict:
    display = viewer_world(world, history=history)
    names = {tile["id"]: tile["name"] for tile in display["tiles"]}
    planned, restores = viewer_plan(overlay, names)
    groups = {}
    for tile in display["tiles"]:
        tile["planned"] = planned.pop(tile["id"], [])
        groups.setdefault((tile["room"], tile["room_label"]), []).append(tile)
    entrance = groups.pop(("entrance", ROOM_NAMES["entrance"]), [])
    rooms = []
    for index, ((room, label), devices) in enumerate(groups.items()):
        section = room if label == ROOM_NAMES.get(room) else f"{room}-{index}"
        rooms.append((section, room, label, devices[0]["scene_zone"], devices))
    return {
        **display,
        "rooms": rooms,
        "entrance_devices": entrance,
        "room_names": ROOM_NAMES,
        "unplaced": planned.items(),
        "has_preparation": overlay["has_preparation"],
        "overlay_errors": overlay["errors"],
        "restores": restores,
    }


@dataclass(frozen=True)
class Control:
    key: str
    label: str
    values: dict = field(default_factory=dict)
    start: bool = False
    panel_only: bool = False


def device_controls(device: Device, *, appliance: bool) -> list[Control]:
    if device.substrate != "virtual":
        return []
    commands = set(device.commands)
    controls = []
    if "color" in commands:
        controls.extend(
            Control(
                f"color_{name}", f"조명 색 바꾸기 · {STATE_WORDS[f'light_{name}']}",
                {"color": {"hue": hue, "saturation": 60, "brightness": 70}},
            )
            for name, hue in (("pink", 330), ("yellow", 55))
        )
    if "color_temp" in commands:
        controls.extend(
            Control(
                f"kelvin_{kelvin}", f"{kelvin}K로 변경", {"color": {"kelvin": kelvin}}
            )
            for kelvin in (2700, 4000, 6500)
        )
    if "play_mood" in commands:
        controls.extend(
            Control(
                scene, f"음악 바꾸기 · {PLAYLISTS['calm']}" if scene == "calm" else f"{label} 켜기",
                {"play_mood": {"scene": scene}},
            )
            for scene, label in SCENES.items()
        )
    if "off" in commands and device.device_type == "display":
        controls.append(Control("display_off", "끄기", {"play_mood": None}))
    if "off" in commands or device.device_type == "light":
        controls.extend(
            (
                Control("power_on", "켜기", {"power": True}),
                Control("power_off", "끄기", {"power": False}),
            )
        )
    if "child_lock" in commands:
        controls.extend(
            (
                Control("lock", "잠그기", {"child_lock": True}),
                Control("unlock", STATE_WORDS["unlocked"], {"child_lock": False}),
            )
        )
    if "clean" in commands:
        clean_value = {"room": device.room_label or ROOM_NAMES.get(device.room, device.room)}
        clean_schema = device.properties.get("clean")
        fields = next((branch["properties"] for branch in clean_schema.schema_.get("anyOf", ())
                       if branch.get("type") == "object"), {}) if clean_schema else {}
        if "mode" in fields:
            clean_value["mode"] = fields["mode"].get("default", fields["mode"]["enum"][0])
        controls.extend(
            (
                Control(
                    "clean",
                    "청소 시작",
                    {"clean": clean_value},
                ),
                Control("stop_clean", STATE_WORDS["cleaning_stopped"], {"clean": None}),
            )
        )
    if "play" in commands:
        controls.extend(
            (
                Control("play", "가족 모임 음악 재생", {"play": {"playlist": "family", "volume": 30}}),
                Control("music_calm", f"음악 바꾸기 · {PLAYLISTS['calm']}", {"play": {"playlist": "calm", "volume": 30}}),
            )
        )
    if "stop" in commands:
        controls.append(Control("stop", "음악 정지", {"play": None}))
    if device.device_type == "purifier" and "mode" in commands:
        controls.extend(
            Control(mode, label, {"mode": mode})
            for mode, label in PURIFIER_MODES.items()
        )
    if device.device_type == "air_conditioner" and "mode" in commands:
        controls.extend(Control(mode, f"에어컨 {label}", {"mode": mode}) for mode, label in AIRCON_MODES.items())
    if device.device_type == "boiler" and "mode" in commands:
        controls.extend(Control(mode, f"보일러 {label}", {"mode": mode}) for mode, label in BOILER_MODES.items())
    course_standby = device.properties.get("course_standby")
    if "set_course_standby" in commands and course_standby:
        fields = course_standby.schema_.get("properties", {})
        course_schema = fields.get("course", {})
        timer = fields.get("finish_in_hours")
        defaults = {"finish_in_hours": timer.get("default", timer["minimum"])} if timer else {}
        controls.extend(
            Control(
                course if course in STYLER_COURSES else f"course_{index}",
                f"{STYLER_COURSES.get(course, course)} 코스 대기",
                {"course_standby": {"course": course, **defaults}},
            )
            for index, course in enumerate(course_schema.get("enum", ()))
        )
        controls.append(Control("clear_course", "대기 설정 해제", {"course_standby": None}))
    if device.device_type == "washer" and "set_course_standby" in commands and "course" in device.properties:
        controls.extend(
            Control(f"course_{index}", f"{course} 코스 대기", {"course": course})
            for index, course in enumerate(device.properties["course"].schema_.get("enum", ()))
        )
    if (
        device.device_type == "oven"
        and device.job
        and device.job.trigger_property is None
    ):
        controls.append(Control("start", "굽기 시작", start=True))
    if device.device_type == "fridge":
        controls.append(
            Control("open_door", "문 열기", {"door_open": True}, panel_only=True)
        )
    return [
        control
        for control in controls
        if not (appliance and control.panel_only)
        and all(
            key in device.properties
            and device.properties[key].local_write
            and device.properties[key].accepts(value)
            for key, value in control.values.items()
        )
    ]
