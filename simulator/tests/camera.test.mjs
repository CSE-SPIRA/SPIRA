import assert from "node:assert/strict";
import test from "node:test";
import { compareObservations, createInsetQueue, insetLayout } from "../spira_simulator/ui/house/camera.js";
import { Raycaster, Vector2, Vector3 } from "../spira_simulator/ui/house/vendor/three.module.min.js";
import { houseHarness, projectedMeshes } from "./house-fixture.mjs";

test("World comparisons use fresh values, new jobs, and entrance events in journal order", () => {
  let state;
  function observe(revision, devices, options = {}) {
    const result = compareObservations(state, { revision, devices, entrance: ["package"], epoch: "world", ...options });
    state = result.state;
    return result.changes.map(({ id }) => id);
  }
  const reading = (id, values, options) => ({ id, current: true, values, ...options });
  const light = reading("light_01", { color: { hue: 50, saturation: 90 } });
  const idle = reading("cleaner_01", { job_status: "idle" });
  const running = reading("cleaner_01", { job_status: "running" }, { order: 3 });
  assert.deepEqual(observe(1, [light, idle]), []);
  assert.deepEqual(observe(2, [reading("light_01", { color: { saturation: 90, hue: 50 } }), idle]), []);
  assert.deepEqual(observe(4, [reading("light_01", {}, { current: false }), running], {
    entrance: ["door", "package"], entranceOrder: 4,
  }), ["cleaner_01", "entrance"]);
  assert.deepEqual(observe(2, [light, idle]), []);
  assert.deepEqual(observe(5, [light, { ...running, jobId: "job_restart" }], { entrance: ["door", "package"] }), ["cleaner_01"]);
  assert.deepEqual(observe(6, [light, reading("cleaner_01", { job_status: "stopped" })]), ["cleaner_01"]);
  assert.deepEqual(observe(7, [{ ...light, order: 7 }]), ["light_01"]);
  assert.deepEqual(observe(7, [{ ...light, order: 7 }]), []);
  assert.deepEqual(observe(0, [light, idle], { epoch: "new-world" }), []);
});

test("the oldest inset leaves when a fourth arrives, and a new reading updates the same entry", () => {
  const queue = createInsetQueue();
  const a = { id: "a", caption: "first" }, b = { id: "b" }, c = { id: "c" }, d = { id: "d" };
  const updated = { ...a, caption: "again" };
  queue.add([a, b, c, updated]);
  assert.deepEqual([...queue.values()], [updated, b, c]);
  queue.add([d]);
  assert.deepEqual([...queue.values()], [b, c, d]);
  queue.retain(new Set(["b", "d"]));
  assert.deepEqual([...queue.values()], [b, d]);
  queue.clear();
  assert.deepEqual([...queue.values()], []);
});

test("inset slots reserve the projected house and existing navigation", () => {
  const points = [{ x: 105, y: 60 }, { x: 420, y: 150 }, { x: 310, y: 310 }, { x: 24, y: 220 }];
  const legend = { left: 270, right: 405, top: 10, bottom: 42 };
  const { slots, scale, shift } = insetLayout(440, 350, points, [legend], 3);
  assert.equal(slots.length, 3);
  assert.ok(scale < 1);
  const center = (24 + 420) / 2;
  const houseLeft = center + (24 - center) * scale + shift;
  const houseRight = center + (420 - center) * scale + shift;
  for (const { left, top, width, height } of slots) {
    assert.ok(left >= 0 && top >= 0 && left + width <= 440 && top + height <= 350);
    assert.ok(left >= houseRight || left + width <= houseLeft);
    assert.ok(top >= legend.bottom || left + width <= legend.left || left >= legend.right);
    for (const other of slots.filter(other => other.left !== left || other.top !== top)) {
      assert.ok(left + width <= other.left || other.left + other.width <= left ||
        top + height <= other.top || other.top + other.height <= top);
    }
  }
});

test("three large corner insets can keep the base fit when the silhouette leaves room", () => {
  const points = [{ x: 360, y: 46 }, { x: 1160, y: 150 }, { x: 1130, y: 760 }, { x: 370, y: 665 }];
  const { slots, scale, shift } = insetLayout(1534, 796, points, [], 3);
  assert.equal(slots.length, 3);
  assert.equal(scale, 1);
  assert.equal(shift, 0);
  assert.ok(slots.every(slot => slot.width === 300 && (slot.left >= 1160 || slot.left + slot.width <= 360)));
});

for (const [viewer, reducedMotion] of [[true, false], [false, true]]) {
  test(`World insets keep the overview fixed, share its renderer and retain manual selection (viewer: ${viewer})`, (t) => {
    const view = houseHarness(t, { viewer, reducedMotion, width: 1040, height: 600 });
    const layer = view.stage.children.find(node => node.className === "house-insets");
    const marks = view.stage.children.find(node => node.className === "house-inset-numbers");
    const panel = () => view.stage.children.find(node => node.className === "house-person-panel");
    view.house.setPersonActionClient(async () => {});
    const before = { light_01: { power: true }, cleaner_01: { job_status: "idle" }, oven_01: { preset: null } };
    function observe(revision, values, options = {}) {
      view.markers(values, {
        dataset: { worldEpoch: "world", worldRevision: String(revision), personNames: '["엄마"]' },
        controls: { light_01: { personTarget: "mqtt:light_01", personActions: "[]" } },
        ...options,
      });
    }
    observe(1, before, { planned: true, captions: { light_01: "켜짐" } });
    view.draw(100);
    const overview = view.camera.matrixWorld.toArray();
    assert.deepEqual(layer.children, []);
    assert.equal(view.renders.length, 1);

    observe(2, { ...before, light_01: { power: false } }, {
      signals: [{ signal: "package", changeOrder: "3" }],
      inventory: { light_01: { changeOrder: "2", beforeContent: "꺼짐", afterContent: "따뜻한 빛" } },
      captions: { light_01: "분홍 빛 · 밝기 80%" }, namedChanges: { light_01: "엄마 · 가전 앱" },
    });
    view.draw(500);
    const [light, entrance] = layer.children;
    assert.equal(light.type, "button");
    const [value, person] = light.children[0].children;
    assert.equal(value.className, "house-inset-value");
    assert.equal(value.textContent, "꺼짐 → 따뜻한 빛");
    assert.equal(light.children[1].textContent, "①");
    assert.equal(entrance.children[1].textContent, "②");
    assert.equal(marks.children[0].textContent, "①");
    assert.equal(marks.children[0].hidden, false);
    const rings = view.scene.getObjectByName("house_floor_rings");
    assert.equal(rings.children[0].visible, true);
    assert.equal(rings.children[0].children[1].visible, !reducedMotion);
    assert.equal(person.className, "house-inset-person");
    assert.equal(person.textContent, "거실 조명 · 거실 · 엄마 · 가전 앱");
    assert.match(light.getAttribute("aria-label"), /^거실 조명/);
    assert.match(entrance.getAttribute("aria-label"), /^현관 · 현관 소식/);
    assert.equal(view.renders.length, 3);
    const [main, ...insets] = view.renders;
    assert.deepEqual(main.camera.matrixWorld.toArray(), overview);
    assert.equal(main.scissor, null);
    for (const pass of insets) {
      assert.equal(pass.scene, main.scene);
      assert.notEqual(pass.camera, main.camera);
      assert.equal(pass.camera, insets[0].camera);
      assert.deepEqual(pass.viewport, pass.scissor);
      assert.notDeepEqual(pass.eye, main.eye);
    }
    const position = [light.style.left, light.style.top];

    observe(4, before, { signals: ["package"], captions: { light_01: "켜짐" } });
    view.draw(1800);
    assert.equal(layer.children[0], light);
    assert.deepEqual([light.style.left, light.style.top], position);
    assert.equal(value.textContent, "분홍 빛 · 밝기 80% → 켜짐");
    assert.equal(person.textContent, "거실 조명 · 거실");

    light.onclick();
    view.draw(2400);
    const selected = view.camera.position.toArray();
    assert.equal(panel().hidden, false);
    assert.equal(layer.hidden, true);
    assert.equal(rings.children[0].visible, false);
    assert.equal(view.renders.length, 1);
    assert.notDeepEqual(selected, main.eye);
    observe(5, { ...before, cleaner_01: { job_status: "running" } }, { signals: ["package"] });
    view.draw(3000);
    assert.deepEqual(view.camera.position.toArray(), selected);
    assert.equal(layer.children.length, 3);
    document.onkeydown({ key: "Escape", preventDefault() {} });
    view.draw(3500);
    assert.equal(panel().hidden, true);
    assert.equal(document.activeElement, light);
    assert.deepEqual(view.camera.matrixWorld.toArray(), overview);
    const insetFit = view.camera.projectionMatrix.toArray();
    assert.equal(layer.hidden, false);
    assert.equal(view.renders.length, 4);

    observe(6, { ...before, cleaner_01: { job_status: "running" }, oven_01: { preset: { temp_c: 180, minutes: 20 } } }, {
      planned: true, signals: ["package"],
    });
    view.draw(4000);
    assert.equal(layer.children.length, 3);
    assert.equal(layer.children[0], entrance);
    assert.ok(!layer.children.includes(light));
    assert.deepEqual(layer.children.map(inset => inset.children[1].textContent), ["①", "②", "③"]);
    assert.equal(marks.children[0].hidden, true);
    assert.equal(marks.children[1].textContent, "②");
    assert.equal(marks.children[2].textContent, "③");
    view.draw(30_000);
    assert.equal(rings.children[1].children[1].visible, false);
    assert.equal(layer.children.length, 3);
    assert.deepEqual(view.camera.matrixWorld.toArray(), overview);
    assert.deepEqual(view.camera.projectionMatrix.toArray(), insetFit);
  });
}

test("recordings without episode history keep numbered inset positions", t => {
  const view = houseHarness(t, { width: 1040, height: 600 });
  const layer = view.stage.children.find(node => node.className === "house-insets");
  const marks = view.stage.children.find(node => node.className === "house-inset-numbers");
  const readings = {
    light_01: { power: false }, speaker_01: { power: false },
    oven_01: { preset: null }, display_01: { power: false },
  };
  function observe(revision) {
    view.markers(readings, { dataset: { worldEpoch: "world", worldRevision: String(revision) } });
    view.draw(revision * 100);
  }
  function assertNumbers() {
    const topToBottom = [...layer.children].sort((a, b) =>
      parseFloat(a.style.top) - parseFloat(b.style.top) || parseFloat(a.style.left) - parseFloat(b.style.left));
    assert.deepEqual(topToBottom, layer.children);
    assert.deepEqual(topToBottom.map(inset => inset.children[1].textContent), ["①", "②", "③"]);
    assert.deepEqual(marks.children.filter(mark => !mark.hidden).map(mark => mark.textContent), ["①", "②", "③"]);
  }

  observe(1);
  readings.light_01 = { power: true };
  readings.speaker_01 = { power: true };
  readings.oven_01 = { preset: { temp_c: 180, minutes: 20 } };
  observe(2);
  assertNumbers();
  const [light, speaker, oven] = layer.children;
  const rings = view.scene.getObjectByName("house_floor_rings").children;
  const [lightFloor, speakerFloor, ovenFloor] = rings.map(ring => ring.position.toArray());

  readings.display_01 = { power: true };
  observe(3);
  assertNumbers();
  assert.deepEqual(layer.children.slice(0, 2), [speaker, oven]);
  assert.ok(!layer.children.includes(light));
  assert.deepEqual(rings[0].position.toArray(), speakerFloor);
  assert.deepEqual(rings[1].position.toArray(), ovenFloor);
  assert.notDeepEqual(rings[2].position.toArray(), lightFloor);
});

test("live timeline shows only the selected observation cards and raised numbers on the right", t => {
  const view = houseHarness(t, { width: 1040, height: 600, timelineInsets: true, reducedMotion: true });
  const strip = view.stage.children.find(node => node.className === "house-order-strip");
  const insets = view.stage.children.find(node => node.className === "house-insets");
  const badges = view.stage.children.find(node => node.className === "house-inset-numbers");
  const entries = [
    { id: "display_01", order: 9, after: "그림" },
    { id: "oven_01", order: 12, after: "180°" },
    { id: "light_01", order: 14, after: "노란 빛" },
  ];
  view.markers({ display_01: {}, oven_01: {}, light_01: {}, styler_01: {} }, {
    inventory: { styler_01: { deviceType: "styler", sceneZone: "living_room" } },
    dataset: { worldEpoch: "world", worldRevision: "14", episodeChanges: JSON.stringify({ episode: "live", entries }) },
  });
  view.draw(100);
  const styler = view.scene.getObjectByName("styler_01");
  assert.deepEqual(styler.position.toArray(), [-6.21, .075, -1.36]);
  assert.equal(styler.rotation.y, Math.PI / 2);
  assert.ok(strip.hidden);
  assert.deepEqual(insets.children, []);
  const show = (orders, time, numbers) => {
    view.house.setInsetOrders(orders);
    view.draw(time);
    assert.deepEqual(insets.children.map(inset => inset.children[1].textContent), numbers);
    assert.ok(insets.children.every(inset => parseFloat(inset.style.left) > 520));
    if (numbers.length === 1) assert.equal(insets.children[0].style.top, "12px");
    const marks = badges.children.filter(badge => !badge.hidden);
    assert.deepEqual(marks.map(badge => badge.textContent), numbers);
    assert.ok(marks.every(badge => badge.className.includes("has-leader")));
    assert.ok(view.scene.getObjectByName("house_floor_rings").children.every(ring => !ring.visible));
  };
  view.house.setInsetOrders([]);
  view.draw(150);
  const projection = view.camera.projectionMatrix.toArray();
  show([9], 200, ["①"]);
  assert.deepEqual(view.camera.projectionMatrix.toArray(), projection);
  show([12, 14], 300, ["②", "③"]);
  assert.deepEqual(view.camera.projectionMatrix.toArray(), projection);
  show([], 400, []);
  assert.deepEqual(view.camera.projectionMatrix.toArray(), projection);
  view.house.setInsetOrders([12, 14], [[9, 9]]);
  view.draw(500);
  assert.deepEqual(insets.children.map(inset => inset.children[1].textContent), ["②", "③"]);
  view.house.setInsetOrders([14], []);
  view.draw(600);
  assert.deepEqual(insets.children.map(inset => inset.children[1].textContent), ["①"]);
});

test("the delivery badge points at the parcel by the door and other entrance badges do not", t => {
  const width = 1040, height = 600;
  const view = houseHarness(t, { width, height, timelineInsets: true, reducedMotion: true });
  const entries = [
    { id: "entrance", order: 3, after: "택배 들임" },
    { id: "entrance", order: 4, after: "손님 도착" },
  ];
  view.markers({ styler_01: {} }, {
    signals: [{ signal: "presence", changeOrder: "4" }, { signal: "package", changeOrder: "3" }],
    dataset: { worldEpoch: "world", worldRevision: "4", episodeChanges: JSON.stringify({ episode: "live", entries }) },
  });
  view.house.setInsetOrders([3], []);
  view.draw(100);
  const parcel = view.scene.getObjectByName("delivery_parcel");
  const door = view.scene.getObjectByName("entrance_door");
  const styler = view.scene.getObjectByName("styler_01");
  assert.ok(parcel.visible);
  assert.ok(Math.abs(parcel.position.z - door.position.z) < Math.abs(parcel.position.z - styler.position.z));
  const point = parcel.getWorldPosition(parcel.position.clone());
  point.y += .455;
  point.project(view.camera);
  const [badge] = view.stage.children.find(node => node.className === "house-inset-numbers").children;
  assert.ok(Math.abs(parseFloat(badge.style.left) - (point.x + 1) * width / 2) < .001);
  assert.ok(Math.abs(parseFloat(badge.style.top) + 30 - (1 - point.y) * height / 2) < .001);

  const deliveryTop = badge.style.top;
  view.house.setInsetOrders([4], [[3]]);
  view.draw(200);
  assert.notEqual(badge.style.top, deliveryTop);
});

test("episode strip folds older observations and keeps floor rings after insets leave", t => {
  const view = houseHarness(t, { width: 1040, height: 600, reducedMotion: true, orderItemsPerRow: 2 });
  const strip = view.stage.children.find(node => node.className === "house-order-strip");
  const insets = view.stage.children.find(node => node.className === "house-insets");
  const marks = view.stage.children.find(node => node.className === "house-inset-numbers");
  const readings = {
    light_01: { power: false }, speaker_01: { power: true }, oven_01: { preset: null },
    display_01: { power: true },
  };
  const entries = [
    { id: "light_01", after: "따뜻한 빛" },
    { id: "light_01", after: "노란 빛" },
    { id: "speaker_01", after: "재생" },
    { id: "oven_01", after: "180°" },
    { id: "display_01", after: "그림" },
    { id: "entrance", after: "손님 나감" },
  ].map((entry, index) => ({ ...entry, order: index + 1, at: "20:45" }));
  function observe(episode, changes, revision, now, epoch = "world") {
    view.markers(readings, { dataset: {
      worldEpoch: epoch, worldRevision: String(revision),
      episodeChanges: JSON.stringify({ episode, entries: changes }),
    } });
    view.draw(now);
  }
  observe("episode-a", entries.slice(0, 2), 2, 100);
  assert.deepEqual(strip.children.map(row => row.children[0].textContent), ["①", "②"]);
  assert.equal(strip.children[1].children[1].textContent, "20:45");
  assert.match(strip.children[1].children[2].textContent, /거실 조명 노란 빛/);
  observe("episode-a", entries, 6, 200);
  assert.equal(strip.children[0].textContent, "+3");
  assert.deepEqual(strip.children.slice(1).map(row => row.children[0].textContent), ["④", "⑤", "⑥"]);
  assert.deepEqual(insets.children.map(inset => inset.children[1].textContent), ["④", "⑤", "⑥"]);
  const visibleMarks = () => marks.children.filter(mark => !mark.hidden).map(mark => mark.textContent);
  assert.deepEqual(visibleMarks(), ["②", "③", "④", "⑤", "⑥"]);
  observe("episode-a", entries, 6, 30_000);
  assert.deepEqual(visibleMarks(), ["②", "③", "④", "⑤", "⑥"]);
  observe("episode-b", [{ ...entries[0], order: 7 }], 7, 30_100);
  assert.deepEqual(visibleMarks(), ["①"]);
  assert.deepEqual(strip.children.map(row => row.children[0].textContent), ["①"]);
  observe(null, [], 8, 30_200, "reset");
  assert.equal(strip.hidden, true);
  assert.deepEqual(visibleMarks(), []);
});

test("playing speaker shares the selected cover and name between its tag and inset", t => {
  const view = houseHarness(t, { width: 1040, height: 600, reducedMotion: true });
  const tag = view.stage.children.find(node => node.className?.includes("house-speaker-tag"));
  const insets = view.stage.children.find(node => node.className === "house-insets");
  const cover = "https://example.test/selected-cover";
  function observe(revision, reading, track) {
    view.markers({ speaker_01: reading }, {
      dataset: { worldEpoch: "world", worldRevision: String(revision) },
      inventory: { speaker_01: { speakerTrack: track && JSON.stringify(track) } },
    });
    view.draw(revision * 100);
  }
  observe(1, { power: false });
  assert.equal(tag.hidden, true);
  const music = "생일에 어울리는\n신나는 동요를 틀어 줘";
  observe(2, { power: true, play_music: music });
  const inset = insets.children[0].children.find(node => node.className.includes("house-inset-track"));
  for (const node of [tag, inset]) {
    assert.equal(node.hidden, false);
    assert.equal(node.children[0].className, "house-now-playing-glyph");
    assert.equal(node.children[1].hidden, true);
    assert.equal(node.children[0].hidden, true);
    assert.equal(node.children[2].textContent, music);
  }
  observe(2, { power: true, play_music: music }, { name: "신나는 동요 모음", cover_url: cover });
  for (const node of [tag, inset]) {
    assert.equal(node.children[1].hidden, false);
    assert.equal(node.children[1].src, cover);
    assert.equal(node.children[2].textContent, "신나는 동요 모음");
  }
  observe(3, { power: false, play_music: music }, { name: "신나는 동요 모음", cover_url: cover });
  assert.equal(tag.hidden, true);
  assert.equal(inset.hidden, true);
});

test("a first journal reading without a before value opens one numbered ring", t => {
  const view = houseHarness(t);
  const layer = view.stage.children.find(node => node.className === "house-insets");
  const marks = view.stage.children.find(node => node.className === "house-inset-numbers");
  const observe = (revision, inventory) => view.markers({ speaker_01: { play_music: "생일 축하 노래" } }, {
    dataset: { worldEpoch: "world", worldRevision: String(revision) }, inventory,
  });
  observe(1, { speaker_01: { observation: "missing" } });
  view.draw(100);
  assert.equal(layer.children.length, 0);
  observe(2, { speaker_01: { changeOrder: "2", beforeContent: "", afterContent: "생일 축하 노래" } });
  view.draw(200);
  const [inset] = layer.children;
  assert.equal(inset.children[0].children[0].textContent, "생일 축하 노래");
  assert.equal(inset.children[1].textContent, "①");
  assert.equal(marks.children[0].textContent, "①");
  assert.equal(marks.children[0].hidden, false);
  assert.equal(view.scene.getObjectByName("house_floor_rings").children[0].visible, true);
});

for (const [device, beforeContent, afterContent, expected] of [
  ["oven_01", "170° · 25분 · 열풍 · 대기", "180° · 20분 · 열풍 · 대기", "170° · 25분 → 180° · 20분"],
  ["speaker_01", "생일 축하 노래 · 볼륨 40", "생일 축하 노래 · 볼륨 60", "볼륨 40 → 볼륨 60"],
  ["aircon_01", "공기청정 · 30℃ · 바람 강 · 절전 꺼짐", "공기청정 · 30℃ · 바람 강 · 절전", "절전 꺼짐 → 절전"],
  ["styler_01", "패딩 코스 · 대기", "패딩 코스 · 12시간 후 완료", "대기 → 12시간 후 완료"],
  ["washer_01", "울 코스 · 대기", "울 코스 · 12시간 후 완료", "대기 → 12시간 후 완료"],
  ["dishwasher_01", "절약 코스 · 대기", "절약 코스 · 12시간 후 시작", "대기 → 12시간 후 시작"],
  ["rice_cooker_01", "현미 코스 · 대기", "현미 코스 · 12시간 후 완료", "대기 → 12시간 후 완료"],
  ["rice_cooker_01", "백미 코스 · 12시간 후 완료", "백미 코스 · 대기", "12시간 후 완료 → 대기"],
  ["display_01", "배경화면 · A", "배경화면 · B", "A → B"],
  ["light_01", "꺼짐", "따뜻한 빛", "꺼짐 → 따뜻한 빛"],
  ["oven_01", "170° · 25분 · 열풍 · 대기", "170° · 열풍 · 굽는 중", "25분 · 대기 → 굽는 중"],
  ["speaker_01", "생일 축하 노래", "생일 축하 노래 · 볼륨 60", "볼륨 60"],
  ["light_01", "따뜻한 빛", "따뜻한 빛", "따뜻한 빛"],
  ["display_01", `배경화면 · ${"연둣빛 나무 사이로 ".repeat(80)}`, "꺼짐", "배경화면 → 꺼짐"],
]) {
  test(`${device} inset caption reads ${expected}`, t => {
    const view = houseHarness(t);
    const layer = view.stage.children.find(node => node.className === "house-insets");
    view.markers({ [device]: {} }, { dataset: { worldEpoch: "world", worldRevision: "1" } });
    view.markers({ [device]: {} }, {
      dataset: { worldEpoch: "world", worldRevision: "2" },
      inventory: { [device]: { changeOrder: "2", beforeContent, afterContent } },
    });
    view.draw(200);
    const [inset] = layer.children;
    assert.equal(inset.children[0].children[0].textContent ?? "", expected);
  });
}

for (const [device, beforeContent, afterContent, beforeStart, afterStart] of [
  ["display_01", "배경화면 · 비 내리는 숲\n창가에 켜 둔 작은 등불",
    `배경화면 · ${"연둣빛 나무 사이로 아침 햇살이 내려오고 ".repeat(40)}`, "비 내리는 숲", "연둣빛 나무"],
  ["fridge_01", "딸기는 씻지 말고 냉장 보관\n먹기 직전에 씻어 주세요",
    "과일은 겉에 묻은 물기를 닦아 아래 칸에 넣고 ".repeat(40), "딸기는 씻지 말고", "과일은 겉에 묻은"],
]) {
  test(`${device} inset fits one value line at the regular font size with both reading prefixes`, t => {
    const view = houseHarness(t, { width: 1600, height: 950, insetTextWidth: text => Array.from(text).length * 8 });
    view.markers({ [device]: {} }, { dataset: { worldEpoch: "world", worldRevision: "1" } });
    view.markers({ [device]: {} }, {
      dataset: { worldEpoch: "world", worldRevision: "2" },
      inventory: { [device]: { changeOrder: "2", beforeContent, afterContent } },
    });
    view.draw(200);
    const [inset] = view.stage.children.find(node => node.className === "house-insets").children;
    const [value] = inset.children[0].children;
    const [before, after] = value.textContent.split(" → ");
    assert.ok(before.startsWith(beforeStart));
    assert.ok(after.startsWith(afterStart));
    assert.ok(after.endsWith("…"));
    assert.ok(value.scrollWidth <= value.clientWidth);
    assert.equal(value.style.fontSize, undefined);
    assert.ok(inset.title.includes(afterContent.replace(/^배경화면 · /, "").trim()));
  });
}

for (const [device, beforeContent, afterContent, clip] of [
  ["light_01", "따뜻한 빛", "흰 빛", false],
  ["speaker_01", "정지", "가족 모임 음악 · 볼륨 50", true],
  ["oven_01", "꺼짐", "250° · 180분 · 에어프라이 · 대기", true],
  ["aircon_01", "꺼짐", "공기청정 · 30℃ · 바람 강 · 절전 꺼짐", true],
  ["cleaner_01", "대기 중", "청소 중 · 드레스룸 · 집중", true],
  ["purifier_01", "꺼짐", "탈취 · 바람 강", false],
  ["cooktop_01", "잠금 해제", "어린이 잠금", true],
  ["styler_01", "대기 설정 없음", "패딩 코스 · 12시간 후 완료", true],
  ["washer_01", "대기 설정 없음", "울 코스 · 12시간 후 완료", true],
  ["dishwasher_01", "대기 설정 없음", "절약 코스 · 12시간 후 시작", true],
  ["rice_cooker_01", "대기 설정 없음", "현미 코스 · 12시간 후 완료", true],
]) {
  test(`${device} keeps its value and detail inside a compact inset`, t => {
    const insetTextWidth = text => Array.from(text).reduce((width, char) =>
      width + (char === " " ? 4 : /[\p{Script=Hangul}℃]/u.test(char) ? 14 : 9), 0);
    const view = houseHarness(t, { width: 520, height: 500, insetTextWidth });
    const observe = (revision, text, transition) => view.markers({ [device]: {} }, {
      dataset: { worldEpoch: "world", worldRevision: String(revision) },
      captions: { [device]: text }, inventory: { [device]: transition },
      namedChanges: { [device]: "엄마 · 가전 앱" },
    });
    observe(1, beforeContent);
    observe(2, afterContent, { changeOrder: "2", beforeContent, afterContent });
    view.draw(200);

    const [inset] = view.stage.children.find(node => node.className === "house-insets").children;
    const [value, detail] = inset.children[0].children;
    const full = `${beforeContent} → ${afterContent}`;
    assert.ok(value.scrollWidth <= value.clientWidth);
    assert.match(detail.textContent, /엄마 · 가전 앱/u);
    assert.equal(inset.title.split("\n")[0], full);
    assert.ok(inset.getAttribute("aria-label").includes(full));
    if (clip) {
      assert.match(value.textContent, /…/u);
      assert.ok(value.textContent.startsWith(beforeContent[0]));
      assert.ok(value.textContent.split(" → ")[1].startsWith(afterContent[0]));
    } else {
      assert.equal(value.textContent, full);
    }

    inset.onclick();
    const selection = view.stage.children.find(node => node.className === "house-change-detail");
    assert.ok(selection.textContent.includes(afterContent));
  });
}

for (const beforeKelvin of ["2700", undefined]) {
  test(`warm light inset shows Kelvin using the ${beforeKelvin ? "journal" : "prior observation"}`, t => {
    const view = houseHarness(t);
    const order = revision => ({ worldEpoch: "world", worldRevision: String(revision) });
    const caption = "따뜻한 빛 · 밝기 70%";
    view.markers({ light_01: { color: { kelvin: beforeKelvin ? 2400 : 2700 } } }, {
      dataset: order(1), captions: { light_01: caption },
    });
    view.markers({ light_01: { color: { kelvin: 3000 } } }, {
      dataset: order(2), captions: { light_01: caption },
      inventory: { light_01: { changeOrder: "2", beforeContent: caption, afterContent: caption, beforeKelvin } },
    });
    view.draw(200);
    const [inset] = view.stage.children.find(node => node.className === "house-insets").children;
    assert.equal(inset.children[0].children[0].textContent, "2700K → 3000K");
  });
}

test("the first cleaner inset follows the route when the frame timestamp predates cleaning", t => {
  const view = houseHarness(t, { viewer: true, width: 1600, height: 950 });
  function observe(revision, reading, caption) {
    view.markers({ cleaner_01: reading }, {
      dataset: { worldEpoch: "world", worldRevision: String(revision) },
      captions: { cleaner_01: caption },
    });
  }
  observe(1, { clean: null, in_use: false, job_status: "idle" }, "대기 중");
  view.draw(100);
  assert.equal(view.renders.length, 1);

  const clock = t.mock.method(performance, "now", () => 120);
  observe(2, { clean: { room: "거실", mode: "일반" }, in_use: true, job_status: "running" },
    "청소 중 · 거실 · 일반");
  view.draw(119);
  clock.mock.restore();

  function insetCenter() {
    const inset = view.renders.find(render => render.scissor);
    assert.ok(inset, "the cleaner inset renders");
    const cleaner = view.scene.getObjectByName("cleaner_body");
    const center = cleaner.getWorldPosition(new Vector3()).add(new Vector3(0, .14, 0));
    const { x, y } = center.clone().project(inset.camera);
    assert.ok(Math.abs(x) < .1 && Math.abs(y) < .1, "the inset camera aims at the cleaner");
    return center.toArray();
  }
  const firstCenter = insetCenter();
  view.draw(1000);
  assert.notDeepEqual(insetCenter(), firstCenter, "the cleaner moves along the route");
});

for (const reducedMotion of [false, true]) {
  test(`the cleaner stays centered and visible in the kitchen inset (reduced motion: ${reducedMotion})`, t => {
    const view = houseHarness(t, { width: 1040, height: 600, reducedMotion });
    const ray = new Raycaster();
    const positions = new Set();
    function observe(revision, room, mode) {
      view.markers({
        cleaner_01: { clean: { room, mode }, in_use: true, job_status: "running" },
        oven_01: { preset: null },
      }, {
        dataset: { worldEpoch: "world", worldRevision: String(revision) },
        captions: { cleaner_01: `청소 중 · ${room} · ${mode}` },
        inventory: { cleaner_01: { deviceName: "청소기" } },
      });
    }
    observe(1, "거실", "집중");
    view.draw(100);
    const overview = view.camera.matrixWorld.toArray();

    function checkInset(at, caption) {
      view.draw(at);
      assert.deepEqual(view.camera.matrixWorld.toArray(), overview);
      const inset = view.renders.find(render => render.scissor);
      assert.ok(inset);
      const cleaner = view.scene.getObjectByName("cleaner_body");
      const center = cleaner.getWorldPosition(new Vector3()).add(new Vector3(0, .14, 0));
      assert.ok(center.x > 1.48, "the cleaner is in the kitchen");
      positions.add(center.toArray().join(","));
      const { x, y } = center.project(inset.camera);
      assert.ok(Math.abs(x) < .1 && Math.abs(y) < .1, "the camera aims at the cleaner");
      const { min, max } = projectedMeshes(cleaner, inset.camera);
      assert.ok(min.x > -1 && min.y > -1 && max.x < 1 && max.y < 1, "the body fits in the inset");
      ray.setFromCamera(new Vector2(x, y), inset.camera);
      const visibleMeshes = [];
      view.scene.traverseVisible(mesh => { if (mesh.isMesh) visibleMeshes.push(mesh); });
      const hit = ray.intersectObjects(visibleMeshes, false)[0]?.object;
      assert.ok(hit?.parent === cleaner, `cleaner at ${at}ms is covered by ${hit?.name || hit?.parent?.name || hit?.type}`);
      const [button] = view.stage.children.find(node => node.className === "house-insets").children;
      assert.equal(button.children[0].children[0].textContent, caption);
      assert.equal(button.children[0].children[1].textContent, "청소기 · 주방");
    }

    observe(2, "주방", "일반");
    checkInset(200, "거실 · 집중 → 주방 · 일반");
    observe(3, "주방", "집중");
    const frames = reducedMotion ? [700] : [700, 1300, 1700, 2200, 3000, 3500, 5000];
    for (const at of frames) checkInset(at, "일반 → 집중");
    assert.equal(positions.size > 1, !reducedMotion);
  });
}
