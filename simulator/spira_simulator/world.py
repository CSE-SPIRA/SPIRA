"""Independent device effects, readback, and lifecycle transitions."""

import json
from collections.abc import Callable
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Literal
from zoneinfo import ZoneInfo

from .profile import Device, Profile
from .storage import WorldStorage, identity
from .story_clock import ClockState, story_now

DEVICE_SCHEMA = "spira.device.v1"
SEOUL = ZoneInfo("Asia/Seoul")
PEOPLE = frozenset({"resident", "child", "guest"})
LOCAL_ACTORS = PEOPLE | {"external_automation", "device_self"}
READBACK = frozenset({"current", "stale", "missing", "unavailable"})
ActionPath = Literal["device_panel", "other_app"]


def wall_time() -> datetime:
    return datetime.now(SEOUL)


class InvalidMutation(ValueError):
    pass


def _brightness_write(updates: dict) -> int | float | None:
    color = updates.get("color")
    return updates.get("percent", color.get("brightness") if isinstance(color, dict) else None)


def _light_brightness(state: dict) -> int | float | None:
    values = state["values"]
    color = values.get("color")
    fallback = color.get("brightness", values.get("percent")) if isinstance(color, dict) else values.get("percent")
    return state.get("display_brightness", fallback)


class World:
    def __init__(
        self, path: Path, profile: Profile, clock: Callable[[], datetime] = wall_time
    ):
        self.profile = profile
        self.devices = {device.target: device for device in profile.devices}
        self._wall_time = clock
        self.opened_at = clock()
        self.story_clock: ClockState | None = None
        self.on_media_text: Callable[[str, str], None] | None = None
        self.command_faults: dict[str, str] = {}
        self.read_faults: dict[str, tuple[str, dict]] = {}
        self.store = WorldStorage(path)
        try:
            with self.store.transaction():
                self._seed()
        except BaseException:
            self.store.close()
            raise

    def _seed(self):
        if self.store.control("commands_recorded_since") is None:
            self.store.save_control("commands_recorded_since", self.clock().isoformat())
        old_light = self.store.control("legacy_light")
        for target, device in self.devices.items():
            state = self.store.state(target)
            if state is not None:
                # A live profile can add properties or withdraw enum values.
                defaults = {
                    key: prop.initial for key, prop in device.properties.items()
                    if key not in state["values"]
                    or ("enum" in prop.schema_ and not prop.accepts(state["values"][key]))
                }
                if defaults:
                    state["values"].update(defaults)
                    state["revisions"].update({key: identity("pr") for key in defaults})
                    self.store.save_state(target, state)
                continue
            state = {
                "values": {
                    key: prop.initial for key, prop in device.properties.items()
                },
                "revisions": {key: identity("pr") for key in device.properties},
                "available": device.available and device.substrate == "virtual",
                "occurred_at": self.clock().isoformat(),
                "job_id": None,
                "due": None,
            }
            if (
                old_light
                and self.profile.household_id == "h_042"
                and device.logical_id == "light_01"
                and "power" in device.properties
            ):
                old = json.loads(old_light)
                state["values"]["power"] = old["value"]
                state["revisions"]["power"] = old["witness"]
                state["occurred_at"] = datetime.fromtimestamp(
                    old["at"], SEOUL
                ).isoformat()
            self.store.save_state(target, state)

    @property
    def epoch(self) -> str:
        return self.store.control("world_epoch")

    def reset(self) -> str:
        with self.store.lock:
            with self.store.transaction():
                self.store.reset_rehearsal(self.clock())
                self._seed()
            self.command_faults.clear()
            self.read_faults.clear()
            return self.epoch

    def rehearsal_reset(self) -> dict | None:
        with self.store.lock:
            boundary = self.store.control("rehearsal_reset")
            return json.loads(boundary) if boundary else None

    def _device(self, target: str) -> Device:
        device = self.devices.get(target)
        if device is None:
            raise InvalidMutation("unknown target")
        return device

    def _available(self, device: Device, state: dict) -> bool:
        return device.substrate == "virtual" and state["available"]

    def _discovery(self, device: Device, state: dict) -> dict:
        return {
            "target": device.target,
            "device_type": device.device_type,
            "room": device.room,
            "available": self._available(device, state),
            "substrate": device.substrate,
            "local_operation_reporting": device.local_operation_reporting,
            **({"assumption": device.assumption} if device.assumption else {}),
            "capabilities": {
                "commands": device.commands,
                "properties": list(device.properties),
            },
        }

    def discover(self) -> dict:
        with self.store.lock:
            return {
                "devices": [
                    self._discovery(device, self.store.state(target))
                    for target, device in self.devices.items()
                ]
            }

    def _report(
        self,
        target: str,
        state: dict,
        *,
        observed_at: str,
        available: bool,
        event_type: str | None = None,
        operation_id: str | None = None,
        local_operation: bool = False,
        include_values: bool = True,
    ) -> dict:
        device = self.devices.get(target)
        return {
            "schema": DEVICE_SCHEMA,
            "kind": "state_report",
            "signal_id": identity("sig"),
            "target": target,
            "event_type": event_type,
            "world_revision": state.get("world_revision", self.store.revision),
            "values": state["values"] if include_values else {},
            "revisions": state["revisions"] if include_values else {},
            "occurred_at": state["occurred_at"],
            "observed_at": observed_at,
            "available": available,
            "substrate": device.substrate if device else None,
            "job_id": state["job_id"] if include_values else None,
            "operation_id": operation_id,
            "local_operation": local_operation,
        }

    def _observation(self, target: str) -> tuple[dict, str]:
        now = self.clock().isoformat()
        device = self.devices.get(target)
        state = self.store.state(target) if device else {"occurred_at": now}
        mode, cached = self.read_faults.get(target, ("current", {}))
        available = device is not None and self._available(device, state)
        if not available or mode == "unavailable":
            status = "unavailable"
            report = self._report(
                target, state, observed_at=now, available=False, include_values=False
            )
        elif mode == "stale":
            status = "stale"
            report = self._report(
                target, cached, observed_at=cached["observed_at"], available=True
            )
        else:
            status = mode
            report = self._report(
                target,
                state,
                observed_at=now,
                available=True,
                include_values=mode != "missing",
            )
        return report, status

    def read(self, target: str) -> dict:
        with self.store.lock:
            return self._observation(target)[0]

    def clock(self) -> datetime:
        state = self.story_clock
        now = self._wall_time()
        return story_now(state, now).astimezone(SEOUL) if state is not None else now

    def _job_time(self, observed_at: datetime) -> datetime:
        return self._wall_time() if self.story_clock is not None else observed_at

    def snapshot(
        self, *, include_operator_actions: bool = False, for_display: bool = False
    ) -> dict:
        with self.store.lock:
            devices = []
            for target, device in self.devices.items():
                report, freshness = self._observation(target)
                state = self.store.state(target)
                tile = {
                    **self._discovery(device, state),
                    **{
                        key: report[key]
                        for key in (
                            "values",
                            "revisions",
                            "available",
                            "occurred_at",
                            "observed_at",
                            "job_id",
                        )
                    },
                    "logical_id": device.logical_id,
                    "label": device.label,
                    "observation": freshness,
                    "qualification": (
                        "virtual_only"
                        if device.substrate == "virtual"
                        else "unqualified"
                    ),
                }
                if include_operator_actions:
                    tile["last_operator_action"] = state.get("last_operator_action")
                if tile["values"]:
                    observed_state = (
                        self.read_faults[target][1] if freshness == "stale" else state
                    )
                    if device.device_type == "light":
                        brightness = observed_state.get("display_brightness")
                        if brightness is not None:
                            tile["display_brightness"] = brightness
                    if for_display and tile["values"].get("job_status") == "running" and observed_state["due"]:
                        due = datetime.fromisoformat(observed_state["due"])
                        job_time = self._job_time(datetime.fromisoformat(report["observed_at"]))
                        tile["job_remaining_seconds"] = (due - job_time).total_seconds()
                devices.append(tile)
            return {
                "household_id": self.profile.household_id,
                "world_epoch": self.epoch,
                "world_revision": self.store.revision,
                "now": self.clock().isoformat(),
                "devices": devices,
            }

    def _change(
        self,
        device: Device,
        before: dict,
        updates: dict,
        actor: str,
        at: datetime,
        *,
        event_type: str,
        operation_id: str | None = None,
        operator_action: dict | None = None,
        **state_fields: Any,
    ) -> tuple[dict, list[dict]]:
        after = {
            **before,
            **state_fields,
            "values": {**before["values"], **updates},
            "revisions": {
                **before["revisions"],
                **{key: identity("pr") for key in updates},
            },
            "occurred_at": at.isoformat(),
        }
        details = operator_action or {}
        if device.device_type == "light":
            brightness = _brightness_write(updates)
            if brightness is None and "color" in updates:
                brightness = _light_brightness(before)
            if brightness is not None:
                after["display_brightness"] = brightness
                if brightness != _light_brightness(before):
                    details = {**details, "display_brightness_changed": True}
        if operator_action is not None:
            after["last_operator_action"] = {
                "actor": actor,
                **operator_action,
                "event_type": event_type,
                "occurred_at": after["occurred_at"],
            }
        self._record(device, actor, event_type, before, after,
                     **({"operation_id": operation_id} if operation_id else {}), **details)
        self.store.save_state(device.target, after)
        signals = []
        if self._available(device, after) and device.target not in self.read_faults:
            signals.append(
                self._report(
                    device.target,
                    after,
                    observed_at=at.isoformat(),
                    available=True,
                    event_type=event_type,
                    operation_id=operation_id,
                    local_operation=device.local_operation_reporting
                    and actor in PEOPLE
                    and details.get("action_path") != "other_app",
                )
            )
        return after, signals

    def _record(
        self,
        device: Device,
        actor: str,
        event_type: str,
        before: dict,
        after: dict,
        **details: Any,
    ):
        return self.store.append_truth(
            {
                "actor": actor,
                "logical_id": device.logical_id,
                "target": device.target,
                "event_type": event_type,
                "occurred_at": after["occurred_at"],
                "recorded_at": self._wall_time().isoformat(),
                "before": before["values"],
                "after": after["values"],
                "job_id": after["job_id"],
                "before_available": self._available(device, before),
                "after_available": self._available(device, after),
                **({
                    "before_display_brightness": _light_brightness(before),
                    "after_display_brightness": _light_brightness(after),
                } if device.device_type == "light" else {}),
                **details,
            }
        )

    def _validation(
        self, device: Device, values: dict, *, local: bool = False
    ) -> str | None:
        if (
            not local
            and device.prohibited_properties
            and set(values).intersection(device.prohibited_properties)
        ):
            return "PROHIBITED"
        for key, value in values.items():
            prop = device.properties.get(key)
            if prop is None or not (prop.local_write if local else prop.hub_write):
                return "UNSUPPORTED"
            if not prop.accepts(value):
                return "REJECTED"
        return None if values else "REJECTED"

    def command(
        self, operation_id: str, target: str, desired: dict, expected: dict
    ) -> tuple[dict, list[dict]]:
        with self.store.transaction():
            old_receipt = self.store.receipt(operation_id)
            if old_receipt is not None:
                return old_receipt, []
            self.store.record_command(
                operation_id,
                target,
                self.clock(),
                is_notice=desired.keys() == {"show_notice"},
            )
            status, job_id, signals = self._apply_command(
                operation_id, target, desired, expected
            )
            receipt = {"status": status, "operation_id": operation_id, "job_id": job_id}
            self.store.save_receipt(operation_id, receipt)
        if status == "ACCEPTED":
            self._notify_media(target, desired)
        return receipt, signals

    def _notify_media(self, target: str, desired: dict):
        if self.on_media_text is None:
            return
        device = self.devices[target]
        command = {"display": "ai_wallpaper", "speaker": "play_music"}.get(device.device_type)
        if command and isinstance(text := desired.get(command), str):
            with self.store.lock:
                if self.store.state(target)["values"].get(command) == text:
                    self.on_media_text(command, text)

    def mark_commands(self) -> dict:
        with self.store.transaction():
            return self.store.mark_commands(self.clock())

    def command_counts(
        self, start: datetime | None = None, end: datetime | None = None
    ) -> dict | None:
        with self.store.lock:
            if start is None:
                saved = self.store.control("command_marker")
                if saved is None:
                    return None
                marker = json.loads(saved)
                counts = self.store.count_commands(after=marker["sequence"])
                window = {"start": marker["at"], "end": self.clock().isoformat()}
            else:
                counts = self.store.count_commands(start=start, end=end)
                window = {"start": start.isoformat(), "end": end.isoformat()}
            total = {
                key: sum(device[key] for device in counts.values())
                for key in ("notices", "other_commands")
            }
            by_device = {
                device.logical_id: counts.pop(
                    device.target, {"notices": 0, "other_commands": 0}
                )
                for device in self.devices.values()
            }
            return {
                "window": window,
                "recording_since": self.store.control("commands_recorded_since"),
                "total": total,
                "by_device": by_device,
                "unbound_targets": counts,
            }

    @staticmethod
    def _media_updates(device: Device, values: dict, updates: dict) -> dict:
        power = device.properties.get("power")
        if (device.device_type == "speaker" and updates.get("play_music") and "power" not in updates
                and power is not None and power.accepts(True) and values.get("power") is False):
            return {**updates, "power": True}
        # The demo TV has two modes for one screen. Its existing off binding
        # writes play_mood=null, which also turns off a wallpaper.
        if device.device_type != "display" or not {"play_mood", "ai_wallpaper"} <= device.properties.keys():
            return updates
        if ("play_mood" in updates and "ai_wallpaper" not in updates
                and values["ai_wallpaper"] and device.properties["ai_wallpaper"].accepts("")):
            return {**updates, "ai_wallpaper": ""}
        if (updates.get("ai_wallpaper") and "play_mood" not in updates
                and values["play_mood"] and device.properties["play_mood"].accepts(None)):
            return {**updates, "play_mood": None}
        return updates

    def _apply_command(
        self, operation_id: str, target: str, desired: dict, expected: dict
    ):
        device = self.devices.get(target)
        if device is None:
            return "UNSUPPORTED", None, []
        state = self.store.state(target)
        if not self._available(device, state):
            return "UNAVAILABLE", None, []
        status = self._validation(device, desired)
        if status:
            return status, None, []
        if any(
            state["revisions"].get(key) != witness for key, witness in expected.items()
        ):
            return "CONFLICT", None, []
        trigger = device.job.trigger_property if device.job else None
        if (
            trigger in desired
            and desired[trigger] is None
            and state["due"]
            and trigger not in expected
        ):
            return "CONFLICT", None, []

        fault = self.command_faults.pop(target, None)
        if fault == "reject":
            return "REJECTED", None, []
        if fault == "unchanged":
            return "ACCEPTED", None, []
        updates = self._media_updates(device, state["values"], desired)
        # Reapplying the brightness command can change the lamp even when the
        # separate percent property already holds that number.
        brightness = _brightness_write(desired) if device.device_type == "light" else None
        brightness_changed = brightness is not None and brightness != _light_brightness(state)
        if (
            all(state["values"][key] == value for key, value in updates.items())
            and not brightness_changed
            and trigger not in desired
        ):
            return "ACCEPTED", None, []

        job_id, signals = self._effect(device, state, updates, "spira", operation_id)
        return "ACCEPTED", job_id, signals

    def _effect(
        self,
        device: Device,
        state: dict,
        updates: dict,
        actor: str,
        operation_id: str | None = None,
        *,
        start: bool = False,
        operator_action: dict | None = None,
    ) -> tuple[str | None, list[dict]]:
        at = self.clock()
        trigger = device.job.trigger_property if device.job else None
        event_type = f"{device.device_type}.changed"
        if len(updates) == 1:
            prop = device.properties[next(iter(updates))]
            event_type = prop.event_type or event_type
        job_fields = {}
        job_id = None
        if start or (trigger in updates and updates[trigger] is not None):
            job_id = identity("job")
            duration = device.job.duration_seconds
            if device.job.minutes_property:
                preset = state["values"][device.job.minutes_property]
                if isinstance(preset, dict) and "minutes" in preset:
                    duration = preset["minutes"] * 60
            job_fields = {
                "job_id": job_id,
                "due": (self._job_time(at) + timedelta(seconds=duration)).isoformat(),
            }
            updates = {**updates, "in_use": True, "job_status": "running"}
            event_type = f"{device.device_type}.started"
        elif trigger in updates and state["due"]:
            job_fields = {"due": None}
            updates = {**updates, "in_use": False, "job_status": "stopped"}
            event_type = f"{device.device_type}.stopped"
        _, signals = self._change(
            device,
            state,
            updates,
            actor,
            at,
            event_type=event_type,
            operation_id=operation_id,
            operator_action=operator_action,
            **job_fields,
        )
        return job_id, signals

    def local_change(
        self,
        target: str,
        actor: str,
        values: dict,
        *,
        start: bool = False,
        actor_name: str | None = None,
        action_path: ActionPath | None = None,
    ) -> list[dict]:
        if actor not in LOCAL_ACTORS:
            raise InvalidMutation("unknown local actor")
        action = {}
        if actor in PEOPLE:
            action["action_path"] = action_path or "device_panel"
            if actor_name is not None:
                action["actor_name"] = actor_name
        elif actor == "external_automation":
            action["action_path"] = "other_app"
        with self.store.transaction():
            device = self._device(target)
            if device.substrate != "virtual":
                raise InvalidMutation("physical control is unavailable")
            state = self.store.state(target)
            if start and (
                not device.job or device.job.trigger_property is not None or values
            ):
                raise InvalidMutation("this device has no separate local start")
            status = self._validation(device, values, local=True) if not start else None
            if status:
                raise InvalidMutation(status)
            updates = self._media_updates(device, state["values"], values)
            _, signals = self._effect(
                device, state, updates, actor, start=start, operator_action=action
            )
        self._notify_media(target, values)
        return signals

    def home_event(self, action: str) -> list[dict]:
        facts = self.profile.home_signals.get(action)
        if not facts:
            raise InvalidMutation("unknown home observation")
        with self.store.transaction():
            at = self.clock().isoformat()
            recorded_at = self._wall_time().isoformat()
            signals = []
            for fact in facts:
                self.store.append_truth(
                    {
                        "actor": "device_self",
                        "logical_id": None,
                        "target": fact.target,
                        "event_type": fact.event_type,
                        "occurred_at": at,
                        "recorded_at": recorded_at,
                        "before": None,
                        "after": fact.payload,
                    }
                )
                signals.append(
                    {
                        "schema": DEVICE_SCHEMA,
                        "kind": "event_signal",
                        "signal_id": identity("sig"),
                        "target": fact.target,
                        "event_type": fact.event_type,
                        "occurred_at": at,
                        "payload": fact.payload,
                    }
                )
            return signals

    def complete_due(self) -> list[dict]:
        with self.store.transaction():
            now = self.clock()
            job_time = self._job_time(now)
            signals = []
            for device in self.devices.values():
                if device.job is None or device.substrate != "virtual":
                    continue
                current = self.store.state(device.target)
                if (
                    current["job_id"]
                    and current["values"]["job_status"] == "running"
                    and current["due"]
                    and datetime.fromisoformat(current["due"]) <= job_time
                ):
                    # The due time belongs to the current job row, overwritten on replacement.
                    _, pushed = self._change(
                        device,
                        current,
                        {"in_use": False, "job_status": "completed"},
                        "device_self",
                        now,
                        event_type=f"{device.device_type}.completed",
                        due=None,
                    )
                    signals.extend(pushed)
            return signals

    def set_fault(self, target: str, fault: str, mode: str) -> list[dict]:
        with self.store.transaction():
            device = self._device(target)
            state = self.store.state(target)
            if device.substrate != "virtual":
                raise InvalidMutation("physical control is unavailable")
            if fault == "link" and mode in {"online", "offline"}:
                available = mode == "online"
                if available == state["available"]:
                    return []
                at = self.clock().isoformat()
                after = {**state, "available": available, "occurred_at": at}
                self._record(
                    device,
                    "device_self",
                    f"{device.device_type}.availability",
                    state,
                    after,
                )
                self.store.save_state(target, after)
                return [self._observation(target)[0]]
            if fault == "command" and mode in {"clear", "reject", "unchanged"}:
                if mode == "clear":
                    self.command_faults.pop(target, None)
                else:
                    self.command_faults[target] = mode
                return []
            if fault == "readback" and mode in READBACK:
                if mode == "current":
                    self.read_faults.pop(target, None)
                else:
                    self.read_faults[target] = (
                        mode,
                        {
                            **state,
                            "observed_at": self.clock().isoformat(),
                            "world_revision": self.store.revision,
                        },
                    )
                return []
            raise InvalidMutation("unknown fault mode")
