import json
from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml

from hub.spira_hub.config import Installation
from hub.spira_hub.installation_build import build_installation

ROOT = Path(__file__).resolve().parents[2]
DEMO_HOME = ROOT / "server" / "dev" / "home.demo.yaml"
EXPECTED = Path(__file__).parent / "fixtures" / "demo_installation.json"


@pytest.fixture
def demo_devices():
    home = yaml.safe_load(DEMO_HOME.read_text(encoding="utf-8"))
    return {"household_id": "h_test", "revision": home["devices_revision"], "devices": home["extra_devices"]}


def serialize(installation):
    return (json.dumps(installation, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def test_live_installation_matches_demo_fixture(demo_devices):
    assert serialize(build_installation(demo_devices)) == EXPECTED.read_bytes()


def test_live_installation_binds_thinq_appliances_and_new_ids(demo_devices, tmp_path):
    light = next(device for device in demo_devices["devices"] if device["type"] == "light")
    demo_devices["devices"].append({
        **light, "id": "light_guest", "room": "침실", "substrate": "physical", "commands": light["commands"][1:],
    })
    path = tmp_path / "installation.json"
    path.write_bytes(serialize(build_installation(demo_devices)))
    installation = Installation.load(path, "h_test")
    assert installation.delegates.keys() == {device["id"] for device in demo_devices["devices"]}
    assert demo_devices["devices"][-1]["substrate"] == "physical"
    assert installation.delegates["washer_01"].room == "다용도실"
    assert installation.delegates["styler_01"].room == "현관"
    assert installation.delegates["aircon_01"].room == "거실"
    assert installation.bindings["washer_01"].desired(
        SimpleNamespace(cmd="set_course_standby", value={"course": "울", "finish_in_hours": 2})
    ) == {"course": "울", "finish_in_hours": 2}
    aircon = installation.bindings["aircon_01"]
    assert aircon.desired(SimpleNamespace(cmd="mode", value={"mode": "air_clean"})) == {"mode": "air_clean"}
    assert aircon.desired(SimpleNamespace(cmd="temperature", value={"celsius": 22})) == {"target_temp": 22}
    guest_light = installation.bindings["light_guest"]
    assert guest_light.target == "mqtt:light_guest"
    assert guest_light.commands["color_temp"] == {"properties": {"kelvin": "kelvin"}}


def test_live_installation_binds_boiler_and_each_plug(demo_devices, tmp_path):
    path = tmp_path / "installation.json"
    path.write_bytes(serialize(build_installation(demo_devices)))
    installation = Installation.load(path, "h_test")
    boiler = installation.bindings["boiler_01"]
    assert boiler.target == "mqtt:boiler_01"
    assert boiler.desired(SimpleNamespace(cmd="mode", value={"mode": "away"})) == {"mode": "away"}
    assert boiler.desired(SimpleNamespace(cmd="temperature", value={"celsius": 22})) == {"target_temp": 22}
    for device in ("plug_kettle", "plug_living", "plug_coffee"):
        plug = installation.bindings[device]
        assert plug.target == f"mqtt:{device}"
        assert plug.desired(SimpleNamespace(cmd="off", value=None)) == {"power": False}
