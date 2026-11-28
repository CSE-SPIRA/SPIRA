import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MAIN_ROOMS, layoutRooms } from "../spira_simulator/ui/house/rooms.js";
import { Box3, Raycaster, Vector2, Vector3 } from "../spira_simulator/ui/house/vendor/three.module.min.js";
import { houseHarness, projectedMeshes } from "./house-fixture.mjs";

const source = readFileSync(new URL("../../server/dev/home.demo.yaml", import.meta.url), "utf8");
const zoneNames = { 거실: "living_room", 주방: "kitchen" };
const demoHome = source.split("\n").filter(line => line.startsWith('  - {"id":'))
  .map(line => JSON.parse(line.slice(4)))
  .map(({ id, type, room }) => ({ logical_id: id, device_type: type, room: zoneNames[room] }));
const smallHome = JSON.parse(readFileSync(new URL(
  "../spira_simulator/profiles/ep_9120.json", import.meta.url))).devices;
const zones = ["entrance", "living_room", "kitchen"];

function showProfile(view, devices, entrance = true, readings = {}, revision = 1) {
  view.markers(Object.fromEntries(devices.map(({ logical_id }) => [logical_id, readings[logical_id] ?? {}])), {
    inventory: Object.fromEntries(devices.map(({ logical_id, device_type, room }) =>
      [logical_id, { deviceType: device_type, sceneZone: room }])),
    dataset: { worldEpoch: "profile", worldRevision: String(revision) }, entrance,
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

for (const [width, height, expectedTops, expectedScale] of [
  [1600, 950, [71, 293, 515], .831],
  [1920, 1080, [126, 348, 570], .923],
]) {
  test(`three desktop insets clear the demo house and the oven display is readable at ${width}×${height}`, t => {
    const stageWidth = width - 66, stageHeight = Math.round(height * .84) - 2;
    const view = houseHarness(t, { viewer: true, width: stageWidth, height: stageHeight });
    view.stage.parentElement = { querySelector: () => ({
      getBoundingClientRect: () => ({ left: stageWidth - 259, right: stageWidth - 17, width: 242, top: 17, bottom: 45 }),
    }) };
    showProfile(view, demoHome);
    view.draw(100);
    const models = [...zones.map(room => `house_room_${room}`), ...demoHome.map(device => device.logical_id)];
    const houseBounds = () => models.reduce((box, name) => box.union(
      projectedMeshes(view.scene.getObjectByName(name), view.camera)), new Box3());
    const before = houseBounds();
    const eye = view.camera.matrixWorld.toArray();
    showProfile(view, demoHome, true, {
      light_01: { power: true }, display_01: { play_mood: { scene: "calm" } },
      oven_01: { preset: { temp_c: 180, minutes: 20, cook_mode: "grill" } },
    }, 2);
    view.draw(200);
    assert.deepEqual(view.camera.matrixWorld.toArray(), eye);
    const layer = view.stage.children.find(node => node.className === "house-insets");
    const slots = layer.children.map(({ style, hidden }) => {
      assert.equal(hidden, false);
      return [style.left, style.top, style.width, style.height].map(Number.parseFloat);
    });
    assert.deepEqual(slots, expectedTops.map(top => [12, top, 300, 210]));
    const after = houseBounds();
    assert.ok((after.min.x + 1) * stageWidth / 2 >= 324);
    assert.ok(Math.abs((after.max.x - after.min.x) / (before.max.x - before.min.x) - expectedScale) < .002);

    const { camera, viewport } = view.renders.at(-1);
    const screen = view.scene.getObjectByName("oven_screen");
    const bounds = projectedMeshes(screen, camera);
    assert.ok(bounds.min.x > -1 && bounds.max.x < 1 && bounds.min.y > -1 && bounds.max.y < 1);
    const texture = screen.material.map.image;
    const fontSize = Number(/(\d+)px/.exec(texture.textDraws.at(-1).font)?.[1]);
    const textHeight = (bounds.max.y - bounds.min.y) * viewport[3] / 2 * fontSize / texture.height;
    assert.ok(textHeight >= 14, `oven text is ${textHeight}px`);
  });
}

test("the full demo house keeps the speaker LED and rising notes clear of the pendant", t => {
  const width = 1534, height = 796;
  const view = houseHarness(t, { viewer: true, width, height });
  showProfile(view, demoHome);
  view.draw(100);
  showProfile(view, demoHome, true, {
    light_01: { power: true }, speaker_01: { play_music: "가족 모임 음악", percent: 100 },
    display_01: { play_mood: { scene: "calm" } },
  }, 2);
  const ray = new Raycaster();
  for (let now = 150; now <= 1450; now += 100) {
    view.draw(now);
    const opaque = [];
    view.scene.traverseVisible(node => { if (node.isMesh && !node.material.transparent) opaque.push(node); });
    const led = view.scene.getObjectByName("speaker_led");
    const notes = view.scene.getObjectByName("speaker_notes");
    for (const part of [led, ...notes.children.flatMap(note => note.children)]) {
      const point = part.getWorldPosition(new Vector3()).project(view.camera);
      ray.setFromCamera(new Vector2(point.x, point.y), view.camera);
      const hit = ray.intersectObjects(opaque, false)[0]?.object;
      assert.ok(hit === part || hit?.parent === part.parent, `the speaker cue is occluded at ${now} ms`);
    }
  }
});
