import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MAIN_ROOMS, layoutRooms } from "../spira_simulator/ui/house/rooms.js";
import { Box3 } from "../spira_simulator/ui/house/vendor/three.module.min.js";
import { houseHarness, projectedMeshes } from "./house-fixture.mjs";

const source = readFileSync(new URL("../../server/dev/home.demo.yaml", import.meta.url), "utf8");
const zoneNames = { 거실: "living_room", 주방: "kitchen" };
const demoHome = source.split("\n").filter(line => line.startsWith('  - {"id":'))
  .map(line => JSON.parse(line.slice(4)))
  .map(({ id, type, room }) => ({ logical_id: id, device_type: type, room: zoneNames[room] }));
const smallHome = JSON.parse(readFileSync(new URL(
  "../spira_simulator/profiles/ep_9120.json", import.meta.url))).devices;
const zones = ["entrance", "living_room", "kitchen"];

function showProfile(view, devices, entrance = true) {
  view.markers(Object.fromEntries(devices.map(({ logical_id }) => [logical_id, {}])), {
    inventory: Object.fromEntries(devices.map(({ logical_id, device_type, room }) =>
      [logical_id, { deviceType: device_type, sceneZone: room }])),
    dataset: { worldEpoch: "profile", worldRevision: "1" }, entrance,
  });
}

const geometry = (view, zone) => view.scene.getObjectByName(`house_room_${zone}`);
const buttons = view => view.stage.children.find(node => node.className === "room-key").children;

test("the live demo's 14 appliances stand within their zones in one wide footprint", (t) => {
  const view = houseHarness(t);
  showProfile(view, demoHome);
  view.draw(100);
  assert.equal(demoHome.length, 14);
  assert.deepEqual(buttons(view).map(button => button.getAttribute("data-room")), zones);
  for (const { room, logical_id: id } of demoHome) {
    const device = view.scene.getObjectByName(id);
    const model = new Box3().setFromObject(device);
    const { x, z } = MAIN_ROOMS[room];
    assert.ok(model.min.x >= x[0] && model.max.x <= x[1], `${id}: x ${model.min.x} to ${model.max.x}`);
    assert.ok(model.min.z >= z[0] && model.max.z <= z[1], id);
    assert.ok(device.visible);
  }
  const span = new Box3().setFromObject(geometry(view, "entrance"))
    .union(new Box3().setFromObject(geometry(view, "kitchen")));
  assert.ok(Math.abs((span.max.x - span.min.x) - 17.12) < .001);
  assert.ok(Math.abs((span.max.z - span.min.z) - 7.95) < .001);
  const partition = mesh => {
    const { min, max } = new Box3().setFromObject(mesh);
    return max.y - min.y > 1 && max.x - min.x < .35 && max.z - min.z > 1;
  };
  for (const zone of ["living_room", "kitchen"]) {
    assert.ok(!geometry(view, zone).children.some(child => child.isMesh && partition(child)));
  }
});

test("a smaller profile omits unused zones and additional zones join the same open floor", (t) => {
  const view = houseHarness(t);
  showProfile(view, smallHome);
  view.draw(100);
  assert.deepEqual(buttons(view).map(button => button.getAttribute("data-room")), zones);
  assert.equal(geometry(view, "bedroom"), undefined);
  assert.equal(view.scene.getObjectByName("washer_01"), undefined);

  const custom = [{ logical_id: "custom_purifier", device_type: "purifier", room: "studio" }];
  showProfile(view, [smallHome[0], ...custom], false);
  view.draw(200);
  const layout = layoutRooms([{ zone: smallHome[0].room }, { zone: "studio" }]);
  assert.deepEqual(buttons(view).map(button => button.getAttribute("data-room")), [smallHome[0].room, "studio"]);
  assert.equal(layout.get(smallHome[0].room).x[1], layout.get("studio").x[0]);
  assert.deepEqual(layout.get(smallHome[0].room).z, layout.get("studio").z);
  assert.equal(geometry(view, "entrance").visible, false);
  const meshes = geometry(view, "studio").children;
  assert.equal(meshes.length, 3, "foundation, floor and outside back wall");
  assert.ok(view.scene.getObjectByName("custom_purifier").visible);
});

test("the actual house geometry fills the binding view dimension on both desktop sizes", (t) => {
  const view = houseHarness(t, { viewer: true });
  showProfile(view, demoHome);
  const css = readFileSync(new URL("../spira_simulator/ui/house/viewer.css", import.meta.url), "utf8");
  const heightPercent = Number(/\.test-home \.house-view\s*\{[^}]*height: (\d+)svh/.exec(css)?.[1]);
  assert.ok(heightPercent >= 70);
  for (const [width, height, at] of [[1600, 950, 100], [1920, 1080, 200]]) {
    Object.assign(view.stage, { clientWidth: width - 64, clientHeight: Math.round(height * heightPercent / 100) });
    view.house.resize();
    view.draw(at);
    const models = [...zones.map(room => `house_room_${room}`), ...demoHome.map(device => device.logical_id)];
    const bounds = models.reduce((box, name) => box.union(
      projectedMeshes(view.scene.getObjectByName(name), view.camera)), new Box3());
    for (const axis of ["x", "y"]) assert.ok(bounds.min[axis] > -1 && bounds.max[axis] < 1);
    assert.ok(Math.max(bounds.max.x - bounds.min.x, bounds.max.y - bounds.min.y) >= 1.7);
  }
});
