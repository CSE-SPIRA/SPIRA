import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { HOUSE_ROOM_VIEWS } from "../spira_simulator/ui/house/house.js";
import { Box3 } from "../spira_simulator/ui/house/vendor/three.module.min.js";
import { houseHarness, projectedMeshes } from "./house-fixture.mjs";

const profile = name => JSON.parse(readFileSync(new URL(
  `../spira_simulator/profiles/${name}.json`, import.meta.url)));
const demoHome = profile("ep_9031").devices.map(device => ({
  ...device,
  room: { styler_01: "dressing_room", purifier_01: "bedroom" }[device.logical_id] ?? device.room,
})).concat({ logical_id: "washer_01", device_type: "washer", room: "utility" });
const smallHome = profile("ep_9120").devices;
const mainRooms = ["entrance", "living_room", "kitchen"];
const allRooms = [...mainRooms, "utility", "dressing_room", "bedroom"];

function showProfile(view, devices, entrance = true) {
  view.markers(Object.fromEntries(devices.map(({ logical_id }) => [logical_id, {}])), {
    inventory: Object.fromEntries(devices.map(({ logical_id, device_type, room }) =>
      [logical_id, { deviceType: device_type, sceneZone: room }])),
    dataset: { worldEpoch: "profile", worldRevision: "1" }, entrance,
  });
}

function roomButtons(view) {
  return view.stage.children.find(node => node.className === "room-key").children;
}

for (const [width, height] of [[1470, 824], [1226, 662], [372, 261]]) {
  test(`Simulator room buttons frame the profile's devices at ${width}×${height}`, (t) => {
    const view = houseHarness(t, { width, height, viewer: true });
    showProfile(view, demoHome);
    assert.deepEqual(roomButtons(view).map(button => button.getAttribute("data-room")), allRooms);
    for (const [index, button] of roomButtons(view).entries()) {
      const room = button.getAttribute("data-room");
      assert.ok(HOUSE_ROOM_VIEWS[room]);
      button.onclick();
      view.draw(2000 * (index + 1));
      assert.equal(button.getAttribute("aria-pressed"), "true");
      view.scene.updateMatrixWorld(true);
      const ids = demoHome.filter(device => device.room === room).map(device => device.logical_id);
      if (room === "entrance") ids.push("entrance_door");
      for (const id of ids) {
        const { min, max } = projectedMeshes(view.scene.getObjectByName(id), view.camera);
        assert.ok(min.x > -.9 && max.x < .9 && min.y > -1 && max.y < 1, `${room}: ${id}`);
      }
    }
    roomButtons(view).at(-1).onclick();
    view.draw(2000 * (allRooms.length + 1));
    assert.deepEqual(view.camera.position.toArray(), [8.5, 10.6, 17.4]);
  });
}

test("the demo appliances stand in their own wing rooms and the small home only draws its own rooms", (t) => {
  const view = houseHarness(t);
  showProfile(view, demoHome);
  view.draw(100);
  for (const [room, device] of [["utility", "washer_01"], ["dressing_room", "styler_01"], ["bedroom", "purifier_01"]]) {
    const bounds = new Box3().setFromObject(view.scene.getObjectByName(`house_room_${room}`));
    const model = new Box3().setFromObject(view.scene.getObjectByName(device));
    assert.ok(model.min.x > bounds.min.x && model.max.x < bounds.max.x, device);
    assert.ok(model.min.z > bounds.min.z && model.max.z < bounds.max.z, device);
    assert.ok(bounds.max.y < 1.3);
  }

  const wingFrame = view.camera.left;
  showProfile(view, smallHome);
  view.draw(200);
  assert.deepEqual(roomButtons(view).map(button => button.getAttribute("data-room")), mainRooms);
  for (const room of allRooms.slice(3)) assert.equal(view.scene.getObjectByName(`house_room_${room}`), undefined);
  assert.notEqual(view.camera.left, wingFrame);

  showProfile(view, [{ logical_id: "custom_purifier", device_type: "purifier", room: "studio" }], false);
  view.draw(300);
  assert.deepEqual(roomButtons(view).map(button => button.getAttribute("data-room")), ["studio"]);
  assert.ok(mainRooms.every(room => !view.scene.getObjectByName(`house_room_${room}`).visible));
  assert.ok(view.scene.getObjectByName("custom_purifier").visible);
});

test("the actual house geometry fits both desktop viewports and refits on resize", (t) => {
  const view = houseHarness(t, { viewer: true });
  showProfile(view, demoHome);
  const css = readFileSync(new URL("../spira_simulator/ui/house/viewer.css", import.meta.url), "utf8");
  const heightPercent = Number(/\.test-home \.house-view\s*\{[^}]*height: (\d+)svh/.exec(css)?.[1]);
  assert.ok(heightPercent >= 70);
  for (const [width, height, at] of [[1600, 950, 100], [1920, 1080, 200]]) {
    Object.assign(view.stage, { clientWidth: width - 64, clientHeight: Math.round(height * heightPercent / 100) });
    view.house.resize();
    view.draw(at);
    const models = [...allRooms.map(room => `house_room_${room}`), ...demoHome.map(device => device.logical_id)];
    const bounds = models.reduce((box, name) => box.union(
      projectedMeshes(view.scene.getObjectByName(name), view.camera)), new Box3());
    for (const axis of ["x", "y"]) assert.ok(bounds.min[axis] > -1 && bounds.max[axis] < 1);
    assert.ok(Math.max(bounds.max.x - bounds.min.x, bounds.max.y - bounds.min.y) >= 1.7);
  }
});
