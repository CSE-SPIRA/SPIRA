import json
from pathlib import Path
from xml.etree import ElementTree

import pytest
import yaml
from fastapi.testclient import TestClient

from hub.spira_hub.installation_build import build_installation
from spira_simulator.api import create_app
from spira_simulator.home_profile import build_profile, scene_zone
from spira_simulator.profile import Profile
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


def test_profile_is_byte_identical_to_demo_peers_at_553faf9(demo_devices):
    profile = profile_for(demo_devices)
    assert (json.dumps(profile, ensure_ascii=False, indent=2) + "\n").encode("utf-8") == BEFORE.read_bytes()


def test_live_home_inventory_renders_room_labels_and_appliance_states(demo_devices, tmp_path):
    profile = Profile.model_validate(profile_for(demo_devices))
    devices = {device.logical_id: device for device in profile.devices}
    assert set(devices) == {device["id"] for device in demo_devices["devices"]}
    washer, aircon = devices["washer_01"], devices["aircon_01"]
    assert (washer.device_type, washer.room) == ("washer", "kitchen")
    assert washer.commands == ["set_course_standby"]
    assert washer.properties["course"].accepts("울")
    assert not washer.properties["course"].accepts("헹굼+탈수")
    assert washer.properties["finish_in_hours"].initial == 0
    assert (aircon.device_type, aircon.room) == ("air_conditioner", "living_room")
    assert aircon.commands == ["mode", "temperature", "wind_strength", "power_save"]
    assert aircon.properties["mode"].schema_["enum"] == ["off", "cool", "heat", "auto", "air_clean"]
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
        for device_id, label, zone in (
            ("washer_01", "주방", "kitchen"),
            ("aircon_01", "거실", "living_room"),
        ):
            heading, card = cards[device_id]
            assert heading == card.get("data-room-label") == label
            assert card.get("data-scene-zone") == zone
        assert cards["washer_01"][1].findtext(".//p[@class='device-value']") == "이불 코스 대기"
        assert cards["aircon_01"][1].findtext(".//p[@class='device-value']") == "공기청정 · 24℃"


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
