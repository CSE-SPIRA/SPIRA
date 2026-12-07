import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { layoutRooms } from "../spira_simulator/ui/house/rooms.js";
import { Box3, Raycaster, Vector2, Vector3 } from "../spira_simulator/ui/house/vendor/three.module.min.js";
import { houseHarness, projectedMeshes } from "./house-fixture.mjs";

const source = readFileSync(new URL("../../server/dev/home.demo.yaml", import.meta.url), "utf8");
const zoneNames = { 현관: "entrance", 거실: "living_room", 주방: "kitchen", 다용도실: "utility" };
const demoHome = source.split("\n").filter(line => line.startsWith('  - {"id":'))
  .map(line => JSON.parse(line.slice(4)))
  .map(({ id, type, room }) => ({ logical_id: id, device_type: type, room: zoneNames[room] }));
const smallHome = JSON.parse(readFileSync(new URL(
  "../spira_simulator/profiles/ep_9120.json", import.meta.url))).devices;
const zones = ["entrance", "living_room", "kitchen"];
const demoZones = [...zones, "utility"];

function showProfile(view, devices, entrance = true, readings = {}, revision = 1, person) {
  view.markers(Object.fromEntries(devices.map(({ logical_id }) => [logical_id, readings[logical_id] ?? {}])), {
    inventory: Object.fromEntries(devices.map(({ logical_id, device_type, room }) =>
      [logical_id, { deviceType: device_type, sceneZone: room }])),
    dataset: { worldEpoch: "profile", worldRevision: String(revision) }, entrance, person,
  });
}

const geometry = (view, zone) => view.scene.getObjectByName(`house_room_${zone}`);
const buttons = view => view.stage.children.find(node => node.className === "room-key").children;
const residentAt = id => ({ [id]: { personAt: "change", personFigure: "adult" } });

function assertInFrame(bounds, margin = 0) {
  for (const axis of ["x", "y", "z"]) {
    assert.ok(bounds.min[axis] > -1 + margin && bounds.max[axis] < 1 - margin,
      `${axis} ranges from ${bounds.min[axis]} to ${bounds.max[axis]}`);
  }
}

function assertVisiblePoints({ scene, camera }, mesh, points, sameGroup = false) {
  const opaque = [];
  scene.traverseVisible(node => { if (node.isMesh && !node.material.transparent) opaque.push(node); });
  const ray = new Raycaster(undefined, undefined, camera.near, camera.far);
  for (const point of points) {
    const { x, y } = point.clone().project(camera);
    ray.setFromCamera(new Vector2(x, y), camera);
    const hit = ray.intersectObjects(opaque)[0]?.object;
    assert.ok(hit === mesh || (sameGroup && hit?.parent === mesh.parent),
      `${mesh.name || mesh.parent.name} is covered at ${point.toArray()} by ${hit?.name || hit?.parent.name || "no hit"}`);
  }
}

function screenPoints(screen, columns, rows) {
  const { width, height } = screen.geometry.parameters;
  return columns.flatMap(x => rows.map(y => screen.localToWorld(new Vector3(x * width, y * height, 0))));
}

test("the live demo's 17 appliances stand within their zones within the former three-room width", (t) => {
  const view = houseHarness(t);
  showProfile(view, demoHome);
  view.draw(100);
  assert.equal(demoHome.length, 17);
  assert.deepEqual(buttons(view).map(button => button.getAttribute("data-room")), demoZones);
  const rooms = layoutRooms(demoHome.map(({ room }) => ({ zone: room })), "현관");
  for (const { room, logical_id: id } of demoHome) {
    const device = view.scene.getObjectByName(id);
    const model = new Box3().setFromObject(device);
    const { x, z } = rooms.get(room);
    assert.ok(model.min.x >= x[0] && model.max.x <= x[1], `${id}: x ${model.min.x} to ${model.max.x}`);
    assert.ok(model.min.z >= z[0] && model.max.z <= z[1], id);
    assert.ok(device.visible);
  }
  const span = new Box3().setFromObject(geometry(view, "entrance"))
    .union(new Box3().setFromObject(geometry(view, "kitchen")))
    .union(new Box3().setFromObject(geometry(view, "utility")));
  assert.ok(Math.abs((span.max.x - span.min.x) - 15.38) < .001);
  assert.ok(Math.abs((span.max.z - span.min.z) - 7.95) < .001);
  const partition = mesh => {
    const { min, max } = new Box3().setFromObject(mesh);
    return max.y - min.y > 1 && max.x - min.x < .35 && max.z - min.z > 1;
  };
  assert.equal(geometry(view, "utility").children.filter(child => child.isMesh && partition(child)).length, 1);
  for (const zone of ["living_room", "kitchen"]) {
    assert.ok(!geometry(view, zone).children.some(child => child.isMesh && partition(child)));
  }
});

test("the demo furniture and screens are placed for the fixed overview", t => {
  const view = houseHarness(t, { viewer: true, width: 1534, height: 796 });
  showProfile(view, demoHome);
  view.draw(100);
  const object = name => view.scene.getObjectByName(name);
  const center = name => new Box3().setFromObject(object(name)).getCenter(new Vector3());
  const x = name => center(name).x;
  assert.ok(Math.abs(x("oven_01") - x("cooktop_01")) < .03);
  assert.ok(x("cooktop_01") < x("rice_cooker_01"));
  assert.ok(x("rice_cooker_01") < x("kitchen_sink"));
  assert.ok(x("kitchen_sink") < x("fridge_01") && x("fridge_01") < x("washer_01"));
  assert.ok(Math.abs(x("dishwasher_01") - x("kitchen_sink")) < .10);
  assert.ok(center("dishwasher_01").y < center("kitchen_sink").y);
  const cooker = object("rice_cooker_01");
  assert.equal(cooker.visible, true);
  assert.equal(cooker.children.filter(mesh => mesh.geometry?.type === "LatheGeometry").length, 2);
  const rice = new Box3().setFromObject(cooker);
  const shelf = new Box3().setFromObject(object("rice_cooker_shelf"));
  const counter = new Box3().setFromObject(object("kitchen_worktop"));
  assert.ok(Math.abs(rice.min.y - shelf.max.y) < .01 && rice.max.y < counter.min.y);
  assert.ok(rice.min.x > shelf.min.x && rice.max.x < shelf.max.x);
  const kettle = new Box3().setFromObject(object("kettle_body"));
  assert.ok(Math.abs(kettle.min.y - counter.max.y) < .01);
  assert.ok(kettle.min.x > counter.min.x && kettle.max.x < counter.max.x);
  const cord = object("kettle_cord");
  const { path } = cord.geometry.parameters;
  const plug = object("plug_indicator").getWorldPosition(new Vector3());
  assert.ok(cord.localToWorld(path.getPoint(0)).distanceTo(plug) < .13);
  assert.ok(kettle.containsPoint(cord.localToWorld(path.getPoint(1))));
  assert.ok(plug.x < kettle.min.x && path.getLength() < .6);

  const cleaner = object("cleaner_body");
  const styler = object("styler_display");
  assertVisiblePoints(view, styler, screenPoints(styler, [0], [0]));
  const cleanerTop = new Box3().setFromObject(cleaner).max.y;
  const cleanerPoint = cleaner.getWorldPosition(new Vector3()).setY(cleanerTop);
  const point = cleanerPoint.project(view.camera);
  const ray = new Raycaster();
  ray.setFromCamera(new Vector2(point.x, point.y), view.camera);
  const opaque = [];
  view.scene.traverseVisible(node => { if (node.isMesh && !node.material.transparent) opaque.push(node); });
  let hit = ray.intersectObjects(opaque, false)[0]?.object;
  while (hit && hit !== cleaner) hit = hit.parent;
  assert.equal(hit?.name, "cleaner_body");

  const table = object("dining_table");
  const chairs = view.scene.getObjectsByProperty("name", "dining_chair");
  assert.equal(chairs.length, 3);
  for (const chair of chairs) {
    const facing = new Vector3(0, 0, -1).applyQuaternion(chair.quaternion);
    const towardTable = table.position.clone().sub(chair.position).setY(0).normalize();
    assert.ok(facing.dot(towardTable) > .99);
  }
});

test("the boiler and both new plug models read in the whole-house view", t => {
  const width = 1534, height = 796;
  const view = houseHarness(t, { viewer: true, width, height });
  showProfile(view, demoHome, true, {
    boiler_01: { mode: "heat", target_temp: 22 }, plug_living: { power: true }, plug_coffee: { power: true },
  });
  view.draw(100);
  const object = name => view.scene.getObjectByName(name);
  const bounds = name => new Box3().setFromObject(object(name));
  const boiler = bounds("boiler_body"), washer = bounds("washer_01");
  const utility = layoutRooms(demoHome.map(({ room }) => ({ zone: room }))).get("utility");
  assert.ok(Math.abs(boiler.min.z - (utility.z[0] + .235)) < .01);
  assert.ok(boiler.min.y > washer.max.y);
  assert.ok(Math.abs(boiler.getCenter(new Vector3()).x - washer.getCenter(new Vector3()).x) < .08);

  const strip = bounds("living_power_strip"), consoleTop = bounds("tv_console");
  assert.ok(Math.abs(strip.min.y - consoleTop.max.y) < .01);
  assert.ok(strip.min.x > consoleTop.min.x && strip.max.x < consoleTop.max.x);
  assert.ok(strip.min.z > consoleTop.min.z && strip.max.z < consoleTop.max.z);
  const machine = bounds("coffee_machine"), counter = bounds("kitchen_worktop");
  assert.ok(Math.abs(machine.min.y - counter.max.y) < .01);
  assert.ok(machine.min.x > bounds("kettle_body").getCenter(new Vector3()).x && machine.max.x < counter.max.x);
  assert.ok(machine.min.z > counter.min.z && machine.max.z < counter.max.z);

  for (const name of ["boiler_body", "living_power_strip", "coffee_machine"]) {
    const projectedWidth = projectedMeshes(object(name), view.camera).getSize(new Vector3()).x * width / 2;
    assert.ok(projectedWidth >= 40, `${name} projects to ${projectedWidth}px`);
  }
  for (const [name, surfacePoint] of [
    ["living_set_top_box", [0, .02, .092]], ["living_strip_socket", [.014, .006, .016]],
    ["coffee_spout", [0, 0, .052]], ["coffee_cup", [0, 0, .05]], ["boiler_display", [0, 0, 0]],
  ]) {
    const surface = object(name);
    assertVisiblePoints(view, surface, [surface.localToWorld(new Vector3(...surfacePoint))]);
  }
  for (const id of ["plug_living", "plug_coffee"]) {
    const led = object(id).getObjectByName("plug_indicator");
    assertVisiblePoints(view, led, [led.getWorldPosition(new Vector3())]);
  }
});

test("a boiler mode change marks the wall-mounted boiler above the washer", t => {
  const width = 1534, height = 796;
  const view = houseHarness(t, { viewer: true, width, height, reducedMotion: true });
  showProfile(view, demoHome, true, { boiler_01: { mode: "heat", target_temp: 22 } });
  view.draw(100);
  showProfile(view, demoHome, true, { boiler_01: { mode: "away", target_temp: 22 } }, 2);
  view.draw(200);

  const ring = view.scene.getObjectByName("house_floor_rings").children[0];
  const washer = new Box3().setFromObject(view.scene.getObjectByName("washer_01"));
  assert.ok(ring.position.y > washer.max.y, "the change ring is above the washer");
  const anchor = new Vector3(7.71, 2.68, -3.44).project(view.camera);
  const [badge] = view.stage.children.find(node => node.className === "house-inset-numbers").children;
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, "①");
  assert.ok(Math.abs(parseFloat(badge.style.left) - (anchor.x + 1) * width / 2) < .001);
  assert.ok(Math.abs(parseFloat(badge.style.top) - (1 - anchor.y) * height / 2) < .001);

  const [inset] = view.stage.children.find(node => node.className === "house-insets").children;
  assert.equal(inset.children[1].textContent, badge.textContent);
  inset.onclick();
  view.draw(300);
  assert.equal(view.renders.length, 1);
  assertInFrame(projectedMeshes(view.scene.getObjectByName("boiler_display"), view.camera));
});

test("the utility room close-up keeps the washer and boiler display in frame", t => {
  const view = houseHarness(t, { viewer: true, width: 1534, height: 796, reducedMotion: true });
  showProfile(view, demoHome, true, { boiler_01: { mode: "heat", target_temp: 22 } });
  const utility = buttons(view).find(button => button.getAttribute("data-room") === "utility");
  assert.equal(utility.textContent, "다용도실");
  utility.onclick();
  view.draw(100);
  assert.equal(utility.getAttribute("aria-pressed"), "true");
  for (const id of ["washer_01", "boiler_01"]) {
    assertInFrame(projectedMeshes(view.scene.getObjectByName(id), view.camera), .05);
  }
  const display = view.scene.getObjectByName("boiler_display");
  assertVisiblePoints(view, display, screenPoints(display, [-.49, 0, .49], [-.49, 0, .49]));
});

test("only the six LG appliances carry the LG wordmark", t => {
  const view = houseHarness(t);
  showProfile(view, demoHome);
  view.draw(100);
  const marked = [];
  view.scene.traverseVisible(mesh => {
    for (const { text } of mesh.material?.map?.image?.textDraws ?? []) {
      if (/^LG\b/u.test(text)) marked.push(mesh.parent.name);
    }
  });
  assert.deepEqual(marked.sort(), ["aircon_01", "dishwasher_01", "display_01", "fridge_01", "styler_01", "washer_01"]);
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
    const models = [...demoZones.map(room => `house_room_${room}`), ...demoHome.map(device => device.logical_id)];
    const bounds = models.reduce((box, name) => box.union(
      projectedMeshes(view.scene.getObjectByName(name), view.camera)), new Box3());
    for (const axis of ["x", "y"]) assert.ok(bounds.min[axis] > -1 && bounds.max[axis] < 1);
    assert.ok(Math.max(bounds.max.x - bounds.min.x, bounds.max.y - bounds.min.y) >= 1.7);
  }
});

for (const [width, height, expectedTops] of [
  [1600, 950, [71, 293, 515]],
  [1920, 1080, [126, 348, 570]],
]) {
  test(`three desktop insets clear the demo house and the oven display is readable at ${width}×${height}`, t => {
    const stageWidth = width - 66, stageHeight = Math.round(height * .84) - 2;
    const view = houseHarness(t, { viewer: true, width: stageWidth, height: stageHeight });
    view.stage.parentElement = { querySelector: () => ({
      getBoundingClientRect: () => ({ left: stageWidth - 259, right: stageWidth - 17, width: 242, top: 17, bottom: 45 }),
    }) };
    showProfile(view, demoHome);
    view.draw(100);
    const models = [...demoZones.map(room => `house_room_${room}`), ...demoHome.map(device => device.logical_id)];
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
    assert.ok(after.max.x - after.min.x <= before.max.x - before.min.x + .001);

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

const wallpaperFontSize = font => Number(/(\d+)px/.exec(font)[1]);
// Approximate the Hangul advance and spaces for the test canvas.
const wallpaperTextWidth = (line, font) => [...line].reduce((width, char) =>
  width + (char === " " ? .25 : 1), 0) * wallpaperFontSize(font);

test("the TV inset frames the artwork and gallery label above the resident at both desktop sizes", t => {
  const view = houseHarness(t, { viewer: true, width: 1534, height: 796, textWidth: wallpaperTextWidth });
  showProfile(view, demoHome);
  view.draw(100);
  showProfile(view, demoHome, true, { display_01: { ai_wallpaper: "지우의 일곱 번째 생일" } },
    2, residentAt("display_01"));
  view.load(view.images.at(-1));

  for (const [width, height, time] of [[1600, 950, 200], [1920, 1080, 300]]) {
    Object.assign(view.stage, { clientWidth: width - 66, clientHeight: Math.round(height * .84) - 2 });
    view.house.resize();
    view.draw(time);
    const inset = view.renders.at(-1);
    const { camera, viewport, scissor } = inset;
    assert.deepEqual(scissor, viewport);
    assert.deepEqual(viewport.slice(2), [288, 149]);
    const screen = view.scene.getObjectByName("tv_screen");
    const resident = view.scene.getObjectByName("house_person_display_01");
    assert.ok(resident.visible);
    assert.equal(camera.position.x, screen.getWorldPosition(new Vector3()).x);
    assert.ok(camera.position.y > new Box3().setFromObject(resident).max.y);

    const bounds = projectedMeshes(screen, camera);
    assertInFrame(bounds, .05);
    const insetEdges = [-.499, 0, .499];
    assertVisiblePoints(inset, screen, screenPoints(screen, insetEdges, insetEdges));
    const texture = screen.material.map.image;
    const { text, font, x, y, align } = texture.textDraws.at(-1);
    assert.equal(text, "지우의 일곱 번째 생일");
    assert.equal(align, "left");
    const right = x + wallpaperTextWidth(text, font), size = wallpaperFontSize(font);
    assertVisiblePoints(inset, screen, screenPoints(screen,
      [x, right].map(u => u / texture.width - .5),
      [y - size / 2, y, y + size / 2].map(v => .5 - v / texture.height)));
  }
});

test("the rice cooker cabinet opens for a focused or waiting plan and closes again", t => {
  const view = houseHarness(t);
  const id = "rice_cooker_01";
  view.markers({ [id]: {} });
  view.draw(100);
  const door = view.scene.getObjectByName("rice_cooker_cabinet_door");
  const cooker = view.scene.getObjectByName(id);
  const front = new Box3().setFromObject(door);
  const inner = new Box3().setFromObject(cooker);
  assert.equal(door.rotation.y, 0);
  assert.ok(front.min.z > inner.max.z && front.min.x < inner.min.x && front.max.x > inner.max.x);

  view.house.setPresentation(new Map([[id, { focused: true }]]));
  view.draw(200);
  assert.ok(door.rotation.y < -Math.PI / 2);
  assert.ok(new Box3().setFromObject(door, true).max.x < inner.min.x + .025);

  view.house.setPresentation(new Map());
  view.markers({ [id]: {} }, { planned: true });
  view.draw(300);
  assert.ok(door.rotation.y < -Math.PI / 2);

  view.markers({ [id]: {} });
  view.draw(400);
  assert.equal(door.rotation.y, 0);
});

test("adjusted appliance insets keep their status surfaces visible next to a resident", async t => {
  const cases = [
    ["cooktop_01", { child_lock: true }, "cooktop_lock"],
    ["dishwasher_01", { course: "표준" }, "dishwasher_display"],
    ["rice_cooker_01", { menu: "백미", finish_in_hours: 2 }, "rice_cooker_display"],
    ["fridge_01", { show_notice: "케이크는 냉장실에 있어요" }, "fridge_notice"],
    ["fridge_01", { super_freeze: true }, "freezer_display"],
    ["oven_01", { preset: { temp_c: 180, minutes: 20, cook_mode: "grill" } }, "oven_screen"],
    ["purifier_01", { mode: "auto" }, "purifier_ring"],
    ["plug_kettle", { power: true }, "plug_indicator"],
    ["plug_living", { power: true }, "plug_indicator"],
    ["plug_coffee", { power: true }, "plug_indicator"],
    ["boiler_01", { mode: "heat", target_temp: 22 }, "boiler_display"],
    ["washer_01", { course: "표준" }, "washer_display"],
    ["styler_01", { course_standby: { course: "표준" } }, "styler_display"],
  ];
  for (const [id, reading, name] of cases) await t.test(`${id}: ${name}`, t => {
    const positions = id === "rice_cooker_01" ? [0] : [-.499, -.25, 0, .25, .499];
    const view = houseHarness(t, { viewer: true, width: 1534, height: 796, reducedMotion: true });
    showProfile(view, demoHome);
    view.draw(100);
    showProfile(view, demoHome, true, { [id]: reading }, 2, residentAt(id));
    view.draw(200);
    const inset = view.renders.at(-1);
    assert.ok(inset.scissor);
    const appliance = view.scene.getObjectByName(id);
    const surface = appliance.getObjectByName(name);
    assertInFrame(projectedMeshes(surface, inset.camera));
    if (id === "fridge_01") {
      const fridge = view.scene.getObjectByName(id);
      assertInFrame(projectedMeshes(fridge, inset.camera));
      for (const part of ["fridge_handle", "freezer_handle"]) {
        const handle = fridge.getObjectByName(part);
        assertVisiblePoints(inset, handle, [handle.getWorldPosition(new Vector3())]);
      }
    }
    const points = surface.geometry.type === "PlaneGeometry"
      ? screenPoints(surface, positions, positions)
      : [surface.getWorldPosition(new Vector3())];
    if (name === "purifier_ring") {
      const center = points.pop();
      const { radius } = surface.geometry.parameters;
      points.push(...[[radius, 0], [-radius, 0], [0, radius], [0, -radius]]
        .map(([x, z]) => center.clone().add(new Vector3(x, 0, z))));
    }
    assertVisiblePoints(inset, surface, points);
    if (["boiler_01", "plug_living", "plug_coffee"].includes(id)) {
      assertInFrame(projectedMeshes(appliance, inset.camera));
      if (id === "boiler_01") {
        const { font } = surface.material.map.image.textDraws.at(-1);
        const textHeight = projectedMeshes(surface, inset.camera).getSize(new Vector3()).y * inset.viewport[3] / 2
          * wallpaperFontSize(font) / surface.material.map.image.height;
        assert.ok(textHeight >= 14, `boiler text is ${textHeight}px`);
      }
      view.stage.children.find(node => node.className === "house-insets").children[0].onclick();
      view.draw(300);
      assert.equal(view.renders.length, 1);
      assertInFrame(projectedMeshes(appliance, view.camera));
      assertVisiblePoints(view, surface, points);
    }
  });
});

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
      assert.ok(hit === part || hit?.parent === part.parent, `the speaker cue ${part.name || part.id} is occluded by ${hit?.name || hit?.parent.name || hit?.parent.parent.name || hit?.geometry.type} ${hit?.position.toArray()} at ${now} ms`);
    }
  }
});

test("the speaker inset centers and enlarges the speaker with its LED and moving notes", t => {
  const view = houseHarness(t, { viewer: true, width: 1534, height: 796 });
  showProfile(view, demoHome);
  view.draw(100);
  showProfile(view, demoHome, true, { speaker_01: { play_music: "가족 모임 음악", percent: 100 } },
    2, residentAt("speaker_01"));

  for (const [width, height, start] of [[1600, 950, 125], [1920, 1080, 1425]]) {
    Object.assign(view.stage, { clientWidth: width - 66, clientHeight: Math.round(height * .84) - 2 });
    view.house.resize();
    for (let time = start; time < start + 1250; time += 50) {
      view.draw(time);
      const inset = view.renders.at(-1);
      const { camera, viewport, scissor } = inset;
      assert.deepEqual(scissor, viewport);
      const speaker = view.scene.getObjectByName("speaker_01");
      const body = projectedMeshes(speaker.children[0], camera);
      const size = body.getSize(new Vector3());
      const center = body.getCenter(new Vector3());
      assert.ok(size.x * viewport[2] / 2 >= 48);
      assert.ok(size.y * viewport[3] / 2 >= 59);
      assert.ok(Math.abs(center.x) < .44 && Math.abs(center.y) < .52, center.toArray());
      assertInFrame(projectedMeshes(speaker, camera), .02);
      const led = speaker.getObjectByName("speaker_led");
      assertVisiblePoints(inset, led, [led.getWorldPosition(new Vector3())]);
      assertVisiblePoints(inset, speaker.children[1], [speaker.localToWorld(new Vector3(0, .14, .132))]);
      const notes = speaker.getObjectByName("speaker_notes");
      assert.ok(notes.visible);
      for (const note of notes.children) {
        for (const part of note.children) {
          assertVisiblePoints(inset, part, [part.getWorldPosition(new Vector3())], true);
        }
      }
    }
  }
});
