import json
from pathlib import Path
from types import SimpleNamespace
from xml.etree import ElementTree

from conftest import Wire
import pytest
import yaml
from fastapi.testclient import TestClient

from hub.spira_hub.config import Binding
from hub.spira_hub.installation_build import build_installation
from spira_simulator.api import create_app
from spira_simulator.home_profile import build_profile, scene_zone
from spira_simulator.profile import Profile
from spira_simulator.story_clock import ClockState
from spira_simulator.surfaces import viewer_world
from spira_simulator.world import World

ROOT = Path(__file__).resolve().parents[2]
DEMO_HOME = ROOT / "server" / "dev" / "home.demo.yaml"
BEFORE = Path(__file__).parent / "fixtures" / "demo_profile_553faf9.json"


@pytest.fixture
def demo_devices():
    home = yaml.safe_load(DEMO_HOME.read_text(encoding="utf-8"))
    return {"devices": home["extra_devices"]}


def profile_for(devices):
    bindings = build_installation(devices)["bindings"]
    return build_profile(devices, "h_test", bindings)


def test_live_profile_retains_the_previous_hub_bindings(demo_devices):
    before = Profile.model_validate_json(BEFORE.read_text(encoding="utf-8"))
    live = Profile.model_validate(profile_for(demo_devices))
    configured_rooms = {device["id"]: scene_zone(device["room"]) for device in demo_devices["devices"]}
    live_by_id = {device.logical_id: device for device in live.devices}
    for old in before.devices:
        new = live_by_id[old.logical_id]
        assert new.room == configured_rooms[old.logical_id]
        assert (new.target, new.device_type, new.commands) == (old.target, old.device_type, old.commands)
        expected = dict(old.properties)
        if old.device_type == "speaker":
            volume = expected["percent"]
            expected["percent"] = volume.model_copy(update={"schema_": {**volume.schema_, "type": "number"}})
        if old.device_type == "fridge":
            notice = expected["show_notice"]
            expected["show_notice"] = notice.model_copy(update={
                "schema_": {"anyOf": [{"type": "string"}, {"type": "null"}]},
            })
        if old.device_type == "air_conditioner":
            mode = expected["mode"]
            expected["mode"] = mode.model_copy(update={"schema_": {"enum": ["off", "cool", "auto", "air_clean"]}})
        assert {key: new.properties[key] for key in expected} == expected


def test_live_home_inventory_renders_room_labels_and_appliance_states(demo_devices, tmp_path):
    profile = Profile.model_validate(profile_for(demo_devices))
    devices = {device.logical_id: device for device in profile.devices}
    assert set(devices) == {device["id"] for device in demo_devices["devices"]}
    washer, aircon = devices["washer_01"], devices["aircon_01"]
    assert (washer.device_type, washer.room) == ("washer", "utility")
    assert devices["styler_01"].room == "entrance"
    assert washer.commands == ["set_course_standby"]
    assert washer.properties["course"].accepts("울")
    assert not washer.properties["course"].accepts("헹굼+탈수")
    assert washer.properties["finish_in_hours"].initial == 0
    assert (aircon.device_type, aircon.room) == ("air_conditioner", "living_room")
    assert aircon.commands == ["mode", "temperature", "wind_strength", "power_save"]
    assert aircon.properties["mode"].schema_["enum"] == ["off", "cool", "auto", "air_clean"]
    assert aircon.properties["target_temp"].initial == 24

    app = create_app(tmp_path / "live.db", profile=profile, operator_enabled=False, broker_enabled=False)
    with TestClient(app) as client:
        world = app.state.world
        world.local_change("mqtt:washer_01", "resident", {"course": "이불"})
        world.local_change("mqtt:aircon_01", "resident", {"mode": "air_clean"})
        view = ElementTree.fromstring(client.get("/sim/viewer?fragment=true").raise_for_status().text)
        cards = {}
        for room in view.findall(".//section[@data-room]"):
            for card in room.findall(".//div[@data-device]"):
                cards[card.get("data-device")] = (room.findtext("h2"), card)
        assert cards.keys() == devices.keys()
        for entry in demo_devices["devices"]:
            device_id, label = entry["id"], entry["room"]
            zone = scene_zone(label)
            heading, card = cards[device_id]
            assert heading == card.get("data-room-label") == label
            assert card.get("data-scene-zone") == zone
        assert cards["speaker_01"][1].get("data-device-name") == "스피커"
        assert cards["washer_01"][1].findtext(".//p[@class='device-value']") == "이불 코스 · 대기"
        assert cards["aircon_01"][1].findtext(".//p[@class='device-value']") == "공기청정 · 24℃ · 바람 자동 · 절전 꺼짐"
        assert cards["boiler_01"][1].get("data-device-name") == "보일러"
        assert cards["boiler_01"][1].get("data-observed-content") == "난방 · 22℃"


def test_boiler_trip_commands_and_independent_plug_readings(demo_devices, tmp_path):
    bindings = build_installation(demo_devices)["bindings"]
    world = World(tmp_path / "trip.db", Profile.model_validate(profile_for(demo_devices)))
    wire = Wire(world)
    plugs = ("plug_kettle", "plug_living", "plug_coffee")
    boiler = "mqtt:boiler_01"

    def run(device, cmd, value=None):
        binding = Binding(native_identity=device, **bindings[device])
        return wire.command(binding.target, binding.desired(SimpleNamespace(cmd=cmd, value=value)))

    def content(device_id):
        return next(tile["content"] for tile in viewer_world(world)["tiles"] if tile["id"] == device_id)

    try:
        assert wire.read(boiler)["values"] == {"mode": "heat", "target_temp": 22}
        assert [wire.read(f"mqtt:{plug}")["values"]["power"] for plug in plugs] == [True, True, True]
        receipt, signals = run("boiler_01", "mode", {"mode": "away"})
        assert receipt["status"] == "ACCEPTED"
        assert [signal["event_type"] for signal in signals] == ["boiler.changed"]
        assert content("boiler_01") == "외출"

        for plug, expected in [("plug_living", [True, False, True]), ("plug_coffee", [True, False, False]),
                               ("plug_kettle", [False, False, False])]:
            receipt, signals = run(plug, "off")
            assert receipt["status"] == "ACCEPTED"
            assert [signal["event_type"] for signal in signals] == ["smart_plug.changed"]
            assert [wire.read(f"mqtt:{item}")["values"]["power"] for item in plugs] == expected

        assert run("boiler_01", "temperature", {"celsius": 29})[0]["status"] == "REJECTED"
        assert run("boiler_01", "temperature", {"celsius": 25})[0]["status"] == "ACCEPTED"
        assert run("boiler_01", "mode", {"mode": "heat"})[0]["status"] == "ACCEPTED"
        assert wire.read(boiler)["values"] == {"mode": "heat", "target_temp": 25}
        assert content("boiler_01") == "난방 · 25℃"
        assert run("boiler_01", "mode", {"mode": "off"})[0]["status"] == "ACCEPTED"
        assert content("boiler_01") == "꺼짐"
    finally:
        world.store.close()


def test_live_profile_reopens_world_with_aircon_previously_in_heat(demo_devices, tmp_path):
    before = Profile.model_validate_json(BEFORE.read_text(encoding="utf-8"))
    path = tmp_path / "world.db"
    target = "mqtt:aircon_01"
    world = World(path, before)
    try:
        world.local_change(target, "resident", {"mode": "heat", "target_temp": 25})
        heating = world.read(target)
        assert heating["values"]["mode"] == "heat"
    finally:
        world.store.close()

    world = World(path, Profile.model_validate(profile_for(demo_devices)))
    try:
        current = world.read(target)
        assert current["values"]["mode"] == "off"
        assert current["revisions"]["mode"] != heating["revisions"]["mode"]
        assert current["values"]["target_temp"] == 25
        assert current["revisions"]["target_temp"] == heating["revisions"]["target_temp"]
        assert Wire(world).command(target, {"mode": "heat"})[0]["status"] == "REJECTED"
    finally:
        world.store.close()


def test_new_ids_use_their_own_command_values(demo_devices):
    devices = {device["type"]: device for device in demo_devices["devices"]}
    purifier = {
        **devices["purifier"], "id": "purifier_guest", "room": "침실",
        "commands": [{"cmd": "mode", "value_schema": {"mode": {"enum": ["sleep"], "default": "sleep"}}}],
    }
    light = {
        **devices["light"], "id": "table_light", "room": "주방",
        "commands": [{"cmd": "color_temp", "value_schema": {"kelvin": {"range": [4000, 5000], "default": 4200}}}],
    }
    profile = Profile.model_validate(profile_for({"devices": [purifier, light]}))
    by_id = {device.logical_id: device for device in profile.devices}
    purifier, light = by_id["purifier_guest"], by_id["table_light"]
    assert purifier.target == "mqtt:purifier_guest"
    assert purifier.room == "bedroom"
    assert purifier.properties["mode"].initial == "sleep"
    assert "power" not in purifier.properties
    assert light.properties["kelvin"].initial == 4200
    assert not light.properties["kelvin"].accepts(3000)


def test_new_property_seeds_when_a_demo_home_reuses_world_state(demo_devices, tmp_path):
    purifier = next(device for device in demo_devices["devices"] if device["type"] == "purifier")
    purifier = {**purifier, "id": "purifier_guest"}
    path = tmp_path / "world.db"
    target = "mqtt:purifier_guest"
    mode_only = {**purifier, "commands": purifier["commands"][:1]}
    world = World(path, Profile.model_validate(profile_for({"devices": [mode_only]})))
    try:
        world.local_change(target, "resident", {"mode": "sleep"})
        before = world.read(target)
    finally:
        world.store.close()


    world = World(path, Profile.model_validate(profile_for({"devices": [purifier]})))
    try:
        after = world.read(target)
        assert after["values"] == {"mode": "sleep", "level": "auto", "power": True}
        assert after["revisions"]["mode"] == before["revisions"]["mode"]
        assert "power" in after["revisions"]
    finally:
        world.store.close()


def test_home_rooms_keep_distinct_zones_in_world_projection(demo_devices, tmp_path):
    washer = next(device for device in demo_devices["devices"] if device["type"] == "washer")
    expected = {
        "거실": "living_room",
        "주방": "kitchen",
        "다용도실": "utility",
        "드레스룸": "dressing_room",
        "침실": "bedroom",
        "작은방": "room_" + "작은방".encode().hex(),
    }
    devices = [
        {**washer, "id": f"washer_{i}", "room": room}
        for i, room in enumerate(expected, start=2)
    ]
    profile = Profile.model_validate(profile_for({"devices": devices}))
    world = World(tmp_path / "zones.db", profile)
    try:
        added_ids = {device["id"] for device in devices}
        tiles = viewer_world(world)["tiles"]
        rooms = {tile["room_label"]: tile["scene_zone"] for tile in tiles if tile["id"] in added_ids}
        assert rooms == expected
        for room, zone in expected.items():
            assert scene_zone(room) == scene_zone(zone) == zone
    finally:
        world.store.close()


def test_live_hub_actions_project_their_observed_values_and_tile_wording(demo_devices, tmp_path):
    raw = build_installation(demo_devices)["bindings"]
    app = create_app(tmp_path / "observed.db", profile=Profile.model_validate(profile_for(demo_devices)),
                     operator_enabled=True, bind_host="127.0.0.1", broker_enabled=False)
    with TestClient(app) as client:
        world = app.state.world
        wire = Wire(world)

        def run(device, command, value=None):
            binding = Binding(native_identity=device, **raw[device])
            desired = binding.desired(SimpleNamespace(cmd=command, value=value))
            receipt, signals = wire.command(binding.target, desired)
            assert receipt["status"] == "ACCEPTED", (device, command, desired)
            assert all(wire.read(binding.target)["values"][key] == expected for key, expected in desired.items())
            return signals

        def cards():
            fragment = ElementTree.fromstring(client.get("/sim/viewer?fragment=true").raise_for_status().text)
            return {card.get("data-device"): card for card in fragment.findall(".//div[@data-device]")}

        hsv = {"hue": 55, "saturation": 60, "brightness": 46}
        run("light_01", "color", hsv)
        run("light_01", "brightness", {"percent": 70})  # The binding's scalar still holds its initial value.
        run("display_01", "play_mood", {"scene": "cinema"})
        run("display_01", "ai_wallpaper", "조용한 저녁")
        assert wire.read("mqtt:display_01")["values"]["play_mood"] is None
        run("cleaner_01", "clean", {"room": "주방", "mode": "집중"})
        run("speaker_01", "play_music", "가족 모임 음악")
        run("speaker_01", "volume", {"percent": 0})
        run("speaker_01", "volume", {"percent": 100})
        run("speaker_01", "volume", {"percent": 65.5})
        run("purifier_01", "mode", {"mode": "deodorize"})
        run("purifier_01", "wind_strength", {"level": "high"})
        run("aircon_01", "mode", {"mode": "cool"})
        run("aircon_01", "temperature", {"celsius": 25})
        run("aircon_01", "wind_strength", {"level": "mid"})
        run("aircon_01", "power_save")
        run("styler_01", "set_course_standby", {"course": "셔츠", "finish_in_hours": 0})
        run("styler_01", "set_course_standby", {"course": "셔츠", "finish_in_hours": 3})
        run("washer_01", "set_course_standby", {"course": "울", "finish_in_hours": 0})
        run("washer_01", "set_course_standby", {"course": "울", "finish_in_hours": 2})
        run("dishwasher_01", "set_course_standby", {"course": "절약", "start_in_hours": 0})
        run("dishwasher_01", "set_course_standby", {"course": "절약", "start_in_hours": 4})
        run("rice_cooker_01", "set_cook_standby", {"menu": "현미", "finish_in_hours": 0})
        run("rice_cooker_01", "set_cook_standby", {"menu": "현미", "finish_in_hours": 1})
        run("oven_01", "set_cook_standby", {"temp_c": 180, "minutes": 20, "cook_mode": "grill"})
        notice = "딸기는 씻지 말고 냉장고에 넣어 주세요. 먹기 직전에 씻어 주세요."
        run("fridge_01", "show_notice", notice)
        run("fridge_01", "super_freeze")
        active = cards()
        expected = {
            "light_01": "노랑 빛 · 밝기 70%",
            "display_01": "배경화면 · 조용한 저녁",
            "cleaner_01": "청소 중 · 주방 · 집중",
            "speaker_01": "가족 모임 음악 · 볼륨 65.5",
            "purifier_01": "탈취 · 바람 강",
            "aircon_01": "냉방 · 25℃ · 바람 중 · 절전",
            "styler_01": "셔츠 코스 · 3시간 후 완료",
            "washer_01": "울 코스 · 2시간 후 완료",
            "dishwasher_01": "절약 코스 · 4시간 후 시작",
            "rice_cooker_01": "현미 코스 · 1시간 후 완료",
            "oven_01": "180° · 20분 · 그릴 · 대기",
        }
        for device, label in expected.items():
            assert active[device].get("data-observed-content") == label
            assert active[device].findtext(".//p[@class='device-value']") == label
            assert active[device].get("data-change-order")
        assert active["light_01"].get("data-display-brightness") == "70"
        assert active["aircon_01"].get("data-before-content") == "냉방 · 25℃ · 바람 중 · 절전 꺼짐"
        assert active["aircon_01"].get("data-after-content") == expected["aircon_01"]
        for device, course in [("styler_01", "셔츠"), ("washer_01", "울"),
                               ("dishwasher_01", "절약"), ("rice_cooker_01", "현미")]:
            assert active[device].get("data-before-content") == f"{course} 코스 · 대기"
            assert active[device].get("data-after-content") == expected[device]
        fridge = active["fridge_01"]
        assert fridge.get("data-observed-content") == f"{notice} · 급속 냉동"
        assert fridge.findtext(".//button[@class='notice-trigger']/span") == notice
        assert fridge.findtext(".//p[@class='notice-detail']") == notice
        assert json.loads(active["speaker_01"].get("data-values")) == {
            "play_music": "가족 모임 음악", "power": True, "percent": 65.5,
        }

        run("display_01", "off")
        assert wire.read("mqtt:display_01")["values"] == {"ai_wallpaper": "", "play_mood": None}
        assert cards()["display_01"].get("data-observed-content") == "꺼짐"
        run("light_01", "color", hsv)
        assert cards()["light_01"].get("data-display-brightness") == "46"

        # The existing appliance-app path produces the same World reading and named caption data.
        result = client.post("/app/device", params={"target": "mqtt:washer_01"},
                             data={"person": "엄마", "control": "course_1"}, follow_redirects=False)
        assert result.status_code == 303
        washer = cards()["washer_01"]
        assert washer.get("data-observed-content").startswith("이불 코스")
        assert washer.find(".//article").get("data-change") == "person"
        assert washer.get("data-inset-person") == "엄마 · 가전 앱"
        assert washer.findtext(".//p[@class='change-marker']") == "엄마 · 가전 앱"


@pytest.mark.parametrize("device", ["styler_01", "washer_01", "dishwasher_01", "rice_cooker_01"])
def test_demo_standby_cycles_only_start_locally(demo_devices, tmp_path, clock, device):
    profile = Profile.model_validate(profile_for(demo_devices))
    world = World(tmp_path / "job.db", profile, clock)
    try:
        target = f"mqtt:{device}"
        wire = Wire(world)
        receipt, events = wire.command(target, {"start": True})
        assert receipt["status"] == "PROHIBITED" and events == []
        assert wire.read(target)["values"]["job_status"] == "idle"
        signal, = world.local_change(target, "resident", {}, start=True, actor_name="엄마")
        assert signal["values"]["job_status"] == "running"
        tile = next(tile for tile in viewer_world(world)["tiles"] if tile["id"] == device)
        assert tile["observed_values"]["in_use"] and tile["change"][0] == "person"
        clock.advance(world.devices[target].job.duration_seconds)
        world.complete_due()
        assert wire.read(target)["values"]["job_status"] == "completed"
        tile = next(tile for tile in viewer_world(world)["tiles"] if tile["id"] == device)
        assert tile["inset_person"] is None
    finally:
        world.store.close()


def test_unknown_appliance_has_a_korean_fallback_name(demo_devices, tmp_path):
    unknown = {
        "id": "custom_sensor", "type": "sensor", "room": "거실",
        "commands": [{"cmd": "off"}],
    }
    profile = Profile.model_validate(profile_for({"devices": [*demo_devices["devices"], unknown]}))
    world = World(tmp_path / "unknown.db", profile)
    try:
        tile = next(tile for tile in viewer_world(world)["tiles"] if tile["id"] == unknown["id"])
        assert tile["name"] == "가전 기기"
        assert tile["content"] == "켜짐"
    finally:
        world.store.close()


def test_viewer_insets_use_the_latest_journal_transition_even_if_polls_miss_it(demo_devices, tmp_path):
    profile = Profile.model_validate(profile_for(demo_devices))
    app = create_app(tmp_path / "transitions.db", profile=profile, operator_enabled=False, broker_enabled=False)
    with TestClient(app) as client:
        world = app.state.world
        world.local_change("mqtt:light_01", "resident", {"power": True, "color": {"kelvin": 3000}})
        world.local_change("mqtt:light_01", "resident", {"power": False})
        world.local_change("mqtt:light_01", "resident", {"power": True})
        view = ElementTree.fromstring(client.get("/sim/viewer?fragment=true").raise_for_status().text)
        light = view.find(".//div[@data-device='light_01']")
        assert light.get("data-before-content") == "꺼짐"
        assert light.get("data-after-content").startswith("따뜻한 빛")
        assert light.get("data-after-content") == light.get("data-observed-content")


def test_viewer_keeps_the_previous_kelvin_when_the_household_words_match(demo_devices, tmp_path):
    profile = Profile.model_validate(profile_for(demo_devices))
    app = create_app(tmp_path / "warm-light.db", profile=profile, operator_enabled=False, broker_enabled=False)
    with TestClient(app) as client:
        world = app.state.world
        world.local_change("mqtt:light_01", "resident", {"power": True, "color": {"kelvin": 2700}})
        world.local_change("mqtt:light_01", "resident", {"color": {"kelvin": 3000}})
        view = ElementTree.fromstring(client.get("/sim/viewer?fragment=true").raise_for_status().text)
        light = view.find(".//div[@data-device='light_01']")
        assert light.get("data-before-kelvin") == "2700"
        assert light.get("data-before-content") == light.get("data-after-content") == light.get("data-observed-content")
        assert light.get("data-observed-content").startswith("따뜻한 빛")


def test_viewer_journal_returns_world_changes_in_order_with_the_operation(demo_devices, tmp_path):
    profile = Profile.model_validate(profile_for(demo_devices))
    app = create_app(tmp_path / "journal.db", profile=profile, operator_enabled=False, broker_enabled=False)
    with TestClient(app) as client:
        world = app.state.world
        wire = Wire(world)
        power = not wire.read("mqtt:light_01")["values"]["power"]
        receipt, _ = wire.command("mqtt:light_01", {"power": power})
        assert receipt["status"] == "ACCEPTED"
        world.home_event("guests_arrive")
        journal = client.get("/sim/journal").raise_for_status().json()
        light, arrival = journal["changes"]
        assert (light["device"], light["values"]["power"]) == ("light_01", power)
        assert light["operation"] == world.store.truth()[0]["operation_id"]
        assert "actor" not in light and "target" not in light
        assert arrival["event"] == "guest_arrived"
        assert light["sequence"] < arrival["sequence"] == journal["world_revision"]
        delta = client.get("/sim/journal", params={
            "after": light["sequence"], "epoch": journal["world_epoch"],
        }).raise_for_status().json()
        assert delta["changes"] == [arrival]


def test_house_replay_reconstructs_s5_and_reads_the_journal_without_mutating_world(demo_devices, tmp_path, clock, monkeypatch):
    profile = Profile.model_validate(profile_for(demo_devices))
    monkeypatch.setattr("spira_simulator.api.World", lambda path, profile: World(path, profile, clock))
    app = create_app(tmp_path / "replay.db", profile=profile, operator_enabled=False, broker_enabled=False)
    with TestClient(app) as client:
        world = app.state.world
        light = "mqtt:light_01"
        world.local_change(light, "resident", {"power": False, "color": {"kelvin": 2700}})
        boundary = clock()
        world.story_clock = ClockState(version=1, real_at=boundary, story_at=boundary.replace(hour=8),
                                       rate=1, ramp_until=None)
        clock.advance(1)
        world.local_change(light, "resident", {"power": True}, actor_name="엄마", action_path="device_panel")
        clock.advance(2)
        world.home_event("guests_arrive")
        clock.advance(3)
        world.local_change(light, "resident", {"power": False})
        before = world.store.truth()
        current = world.snapshot()
        params = {"at": boundary.isoformat(), "epoch": world.epoch}
        replay = client.get("/sim/replay", params=params).raise_for_status().json()

        initial = next(device for device in replay["baseline"]["devices"] if device["id"] == "light_01")
        assert initial["values"]["power"] is False
        assert initial["values"]["color"] == {"kelvin": 2700}
        assert replay["baseline"]["entrance"] == []
        on, bell, door, arrival, off = replay["steps"]
        assert [step["offset_ms"] for step in replay["steps"]] == [0, 2000, 2000, 2000, 5000]
        assert [step["sequence"] for step in replay["steps"]] == sorted(step["sequence"] for step in replay["steps"])
        assert [step["entrance"]["signal"] for step in (bell, door, arrival)] == ["bell", "door", "presence"]
        assert bell["guests"] is None and door["guests"] is None
        assert arrival["guests"]["count"] == 3
        assert "T08:00:01" in on["at"]
        assert on["device"]["before_content"] == "꺼짐"
        assert on["device"]["content"].startswith("따뜻한 빛")
        assert on["device"]["person"] == "엄마 · 기기 패널"
        assert off["device"]["values"]["power"] is False
        assert client.post("/sim/replay", params=params).status_code == 405
        assert client.get("/sim/replay", params={**params, "epoch": "different"}).status_code == 409
        assert world.store.truth() == before
        assert world.snapshot() == current


def test_demo_cleaner_finishes_in_seconds(demo_devices):
    live = Profile.model_validate(profile_for(demo_devices))
    [cleaner] = [device for device in live.devices if device.device_type == "cleaner"]
    assert cleaner.job.duration_seconds == 5
