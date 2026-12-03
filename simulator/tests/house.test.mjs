import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { createLivingLight, entrancePresentation, hsvColor, layoutViewerLabels, personActionClient, projectHouseLabels } from "../spira_simulator/ui/house/house.js";
import { MeshStandardMaterial, PointLight, SRGBColorSpace, Vector3 } from "../spira_simulator/ui/house/vendor/three.module.min.js";
import { houseHarness, projectedMeshes } from "./house-fixture.mjs";
import { MAIN_ROOMS } from "../spira_simulator/ui/house/rooms.js";

test("existing appliance selection toggles its close-up by click or Escape", (t) => {
  const width = 920, height = 560;
  const view = houseHarness(t, { width, height });
  const { house, stage, rendererCanvas } = view;
  const layer = stage.children.find(({ className }) => className === "house-change-markers");
  const detail = stage.children.find(({ className }) => className === "house-change-detail");
  house.showChangeMarkers(["display_01", "light_01", "unknown"], id =>
    id === "light_01" ? { observed: "노란 빛" } : {});
  view.draw(100);
  const overview = view.camera.position.toArray();
  const [display, light] = layer.children;
  assert.equal(layer.children.length, 2);
  assert.ok(layer.children.every(marker => marker.type === "button" && !marker.hidden));
  assert.match(light.getAttribute("aria-label"), /거실 조명 · 조작 보기/);
  assert.notDeepEqual([display.style.left, display.style.top], [light.style.left, light.style.top]);
  assert.ok(detail.hidden);

  light.onclick();
  view.draw(2000);
  assert.ok(display.hidden);
  assert.equal(light.getAttribute("aria-expanded"), "true");
  assert.equal(detail.textContent, "거실 조명 · 노란 빛");
  assert.notDeepEqual(view.camera.position.toArray(), overview);
  light.onclick();
  view.draw(4000);
  assert.ok(detail.hidden);
  assert.deepEqual(view.camera.position.toArray(), overview);

  view.scene.updateMatrixWorld(true);
  const point = new Vector3(-.70, 1.52, -3.419).project(view.camera);
  rendererCanvas.onclick({ clientX: (point.x + 1) * width / 2, clientY: (1 - point.y) * height / 2 });
  assert.equal(display.getAttribute("aria-expanded"), "true");
  assert.equal(detail.hidden, false);
  document.onkeydown({ key: "Escape", preventDefault() {} });
  assert.equal(document.activeElement, display);
  assert.ok(detail.hidden);
  assert.ok(layer.children.every(marker => !marker.hidden));

  light.onclick();
  house.clearChangeMarkers();
  assert.ok(detail.hidden);
  assert.deepEqual(layer.children, []);
});

test("a house device opens its person controls and confirms or reverts the optimistic effect", async (t) => {
  const view = houseHarness(t);
  const { house, stage } = view;
  const names = ["엄마", "아빠", "지아", "손님"];
  const pink = { hue: 330, saturation: 60, brightness: 70 };
  const yellow = { ...pink, hue: 55 };
  const choices = [
    { key: "color_pink", label: "조명 색 바꾸기 · 분홍", values: { color: pink } },
    { key: "color_yellow", label: "조명 색 바꾸기 · 노랑", values: { color: yellow } },
    { key: "power_off", label: "끄기", values: { power: false } },
  ];
  const marker = (color, revision) => view.markers({ light_01: { power: true, color } }, {
    dataset: { worldEpoch: "test-world", worldRevision: String(revision), personNames: JSON.stringify(names) },
    controls: { light_01: { personTarget: "mqtt:light_01", personActions: JSON.stringify(choices) } },
  });
  const post = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    post.push([url.href, options.method, Object.fromEntries(options.body)]);
    return Response.json({ applied: true });
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true, value: { location: { href: "http://localhost:8730/sim/viewer" } },
  });
  t.after(() => delete globalThis.window);
  let finishRead;
  house.setPersonActionClient(personActionClient("/operator/person", () =>
    new Promise(resolve => { finishRead = resolve; })));
  const readBack = (color, revision, observation = "current") => finishRead({
    world_epoch: "test-world", world_revision: revision,
    devices: [{ logical_id: "light_01", values: { power: true, color }, observation, available: true }],
  });
  marker(pink, 1);
  view.draw(1100);
  const lamp = view.scene.children.find(node => node.isPointLight);
  const tint = color => hsvColor({ ...color, brightness: 100 });
  const layer = stage.children.find(({ className }) => className === "house-change-markers");
  const detail = stage.children.find(({ className }) => className === "house-change-detail");
  const panel = stage.children.find(({ className }) => className === "house-person-panel");
  const [light] = layer.children;
  const [who, actions, status] = panel.children;
  const [select] = who.children;
  assert.ok(panel.hidden);
  light.onclick();
  assert.equal(panel.hidden, false);
  assert.equal(detail.hidden, false);
  assert.equal(document.activeElement, select);
  assert.deepEqual(select.children.map(option => option.value), names);
  assert.equal(select.value, "엄마");
  assert.deepEqual(actions.children.map(button => button.textContent), choices.map(choice => choice.label));
  let stopped = false;
  actions.children[1].onkeydown({ key: " ", stopPropagation() { stopped = true; } });
  assert.ok(stopped);
  select.value = "지아";
  select.onchange();

  actions.children[1].onclick();
  assert.deepEqual(post, [[
    "http://localhost:8730/operator/person?target=mqtt%3Alight_01", "POST",
    { person: "지아", control: "color_yellow" },
  ]]);
  assert.equal(status.textContent, "집 상태 확인 중…");
  assert.equal("#" + lamp.color.getHexString(), tint(yellow));
  marker(pink, 1);
  view.draw(1116);
  assert.equal("#" + lamp.color.getHexString(), tint(yellow));
  await settle();
  readBack(yellow, 2);
  await settle();
  assert.equal(status.textContent, "집 상태를 확인했어요.");
  assert.equal("#" + lamp.color.getHexString(), tint(yellow));
  marker(yellow, 2);

  actions.children[0].onclick();
  assert.equal("#" + lamp.color.getHexString(), tint(pink));
  await settle();
  readBack(yellow, 2, "stale");
  await settle();
  assert.equal(status.textContent, "집 상태를 확인하지 못했어요.");
  assert.equal("#" + lamp.color.getHexString(), tint(yellow));

  document.onkeydown({ key: "Escape", preventDefault() {} });
  assert.ok(panel.hidden);
  assert.ok(detail.hidden);
  assert.equal(document.activeElement, light);
  light.onclick();
  assert.equal(select.value, "지아");
});

test("device types select detailed models or labelled appliance boxes", (t) => {
  const view = houseHarness(t, { viewer: true });
  const inventory = {
    light_kitchen: { deviceType: "light", sceneZone: "kitchen", deviceName: "식탁 조명" },
    light_01: { deviceType: "light", sceneZone: "living_room" },
    styler_guest: { deviceType: "styler", sceneZone: "entrance", roomLabel: "드레스룸", deviceName: "스타일러" },
    washer_new: { deviceType: "washer", sceneZone: "entrance" },
    aircon_extra: { deviceType: "air_conditioner", sceneZone: "kitchen" },
    sensor_01: { deviceType: "sensor", sceneZone: "kitchen", deviceName: "온도 센서" },
  };
  const values = Object.fromEntries(Object.keys(inventory).map(id => [id, {}]));
  const person = { light_kitchen: { personAt: "now", personFigure: "adult" } };
  view.markers(values, { inventory, person });
  view.house.showChangeMarkers(["styler_guest"]);
  view.draw(100);
  const model = id => view.scene.getObjectByName(id);
  const isGeneric = id => model(id).children.length === 2 &&
    model(id).children.every(child => child.isMesh);
  const label = id => model(id).children[1].material.map.image.calls.find(([kind]) => kind === "text")[1];
  assert.deepEqual(model("light_01").position.toArray(), [-1.42, 2.73, -.23]);
  assert.ok(isGeneric("light_kitchen") && isGeneric("sensor_01"));
  assert.equal(label("sensor_01"), "온도 센서");
  assert.ok(model("house_person_light_kitchen").position.x > 1.5);
  assert.deepEqual(model("styler_guest").position.toArray(), [-6.21, .075, -1.36]);
  assert.ok(model("washer_new").visible && !isGeneric("washer_new"));
  assert.ok(model("aircon_extra").visible && model("aircon_extra").position.x > 1.5);
  const buttons = view.stage.children.find(({ className }) => className === "house-change-markers");
  buttons.children.find(button => button.getAttribute("aria-label").startsWith("스타일러")).onclick();
  const detail = view.stage.children.find(({ className }) => className === "house-change-detail");
  assert.match(detail.textContent, /^드레스룸 스타일러/);

  delete values.light_01;
  delete values.aircon_extra;
  view.markers(values, { inventory });
  view.draw(2100);
  assert.equal(model("aircon_extra"), undefined);
  assert.ok(!isGeneric("light_kitchen"));
  const kitchen = view.scene.getObjectByName("house_room_kitchen");
  assert.ok(model("light_kitchen").position.x > kitchen.position.x + 1.48);
});

test("observed light values drive the pendant, point light, and room glow", () => {
  const lamp = new PointLight("#ffffff", 0);
  const material = new MeshStandardMaterial();
  const glow = { value: 0 };
  const livingLight = createLivingLight(lamp, material, glow);
  function observe(color, power, at) {
    const snapshot = { devices: [{ logical_id: "light_01", values: { power, color } }] };
    livingLight.update(snapshot.devices[0].values, at);
  }

  const pink = { hue: 330, saturation: 45, brightness: 70 };
  observe(pink, true, 0);
  livingLight.render(0);
  assert.equal(lamp.intensity, 0);
  livingLight.render(500);
  assert.equal(glow.value, .35);
  livingLight.render(1000);
  assert.equal(glow.value, .7);
  assert.equal(lamp.color.getHexString(), "ff8cc6");
  assert.ok(material.emissive.equals(lamp.color));
  const brightIntensity = lamp.intensity;
  const brightEmissive = material.emissiveIntensity;

  observe({ ...pink, brightness: 35 }, true, 1100);
  livingLight.render(2100);
  assert.equal(lamp.intensity, brightIntensity / 2);
  assert.equal(material.emissiveIntensity, brightEmissive / 2);
  assert.equal(lamp.color.getHexString(), "ff8cc6");

  observe({ ...pink, hue: 120 }, true, 2200);
  livingLight.render(3200);
  assert.equal(material.emissive.getHexString(), "8cff8c");
  observe({ ...pink, saturation: 0 }, true, 3300);
  livingLight.render(4300);
  assert.equal(material.emissive.getHexString(), "ffffff");

  observe({ kelvin: 2700 }, true, 4400);
  livingLight.render(5400);
  const warm = lamp.color.clone();
  const whiteIntensity = lamp.intensity;
  observe({ kelvin: 6500 }, true, 5500);
  livingLight.render(6000);
  assert.ok(warm.b < lamp.color.b);
  const midwayBlue = lamp.color.b;
  livingLight.render(6500);
  assert.ok(midwayBlue < lamp.color.b);
  assert.ok(material.emissive.equals(lamp.color));
  assert.equal(lamp.intensity, whiteIntensity);

  observe(pink, false, 6600);
  livingLight.render(7600);
  assert.equal(lamp.intensity, 0);
  assert.equal(material.emissiveIntensity, 0);
  assert.equal(glow.value, 0);
});

test("a new parcel does not reactivate the lock light from a previous door signal", () => {
  assert.deepEqual(entrancePresentation(["presence", "door", "doorbell", "package"]),
    { packagePresent: true, signal: "door" });
  assert.deepEqual(entrancePresentation(["package", "presence", "door", "doorbell"]),
    { packagePresent: true, signal: "package" });
});

test("a guest departure leaves the latest entrance signal in place", () => {
  assert.deepEqual(entrancePresentation(["empty", "presence", "door", "package"]),
    { packagePresent: true, signal: "door" });
  assert.deepEqual(entrancePresentation(["empty", "presence"]),
    { packagePresent: false, signal: undefined });
});

test("scene artwork only overrides its current TV reading", (t) => {
  const view = houseHarness(t);
  view.markers({ display_01: { play_mood: null } });
  view.draw(100);
  const tv = view.canvas(1024);
  view.markers({ display_01: { ai_wallpaper: "조용한 저녁" } });
  const calm = view.images.at(-1);
  view.load(calm);
  assert.match(decodeURIComponent(calm.src), /M64 14A37 37/u);
  assert.deepEqual(tv.slice(-3)[0], ["image", calm.src]);
  view.house.setScene({ slots: [], artwork: { tv: "/calm.jpg" } });
  view.load(view.images.at(-1));
  assert.deepEqual(tv.slice(-3)[0], ["image", "/calm.jpg"]);
  view.markers({ display_01: { ai_wallpaper: "느린 오후" } });
  const day = view.images.at(-1);
  assert.match(decodeURIComponent(day.src), /id="calm-sun"/u);
  view.load(day);
  assert.deepEqual(tv.slice(-3)[0], ["image", day.src]);
  view.markers({ display_01: { play_mood: { scene: "calm" } } });
  assert.deepEqual(tv.slice(-3)[0], ["image", calm.src]);
  view.markers({ display_01: { ai_wallpaper: "느린 오후" } });
  assert.deepEqual(tv.slice(-3)[0], ["image", day.src]);
  assert.equal(view.images.at(-1), day);
  view.markers({ display_01: { play_mood: { scene: "party" } } });
  const party = view.images.at(-1);
  assert.match(decodeURIComponent(party.src), /id="party-garlands"/u);
  view.load(party);
  assert.deepEqual(tv.slice(-3)[0], ["image", party.src]);
});

test("the delivery moment opens the door, brings in the parcel and settles both objects", (t) => {
  const view = houseHarness(t, { timelineInsets: true });
  view.markers({}, { signals: ["package"] });
  view.house.setDeliveryMoment("first delivery");
  view.draw(450);
  const { scene } = view;
  const door = scene.getObjectByName("entrance_door");
  const parcel = scene.getObjectByName("delivery_parcel");
  assert.ok(door.rotation.y < -1);
  assert.ok(parcel.position.z < -4);
  view.draw(850);
  assert.ok(parcel.position.y > .2);
  assert.ok(parcel.position.z > -4);
  view.house.setDeliveryMoment("first delivery");
  view.draw(1650);
  assert.equal(door.rotation.y, 0);
  assert.deepEqual(parcel.position.toArray(), [-5.67, .08, -2.94]);
  view.house.setDeliveryMoment(null);
  view.house.setDeliveryMoment("first delivery");
  view.draw(2100);
  assert.ok(door.rotation.y < -1);
});

test("the cleaner only moves during its selected step, including on return", t => {
  const view = houseHarness(t, { timelineInsets: true });
  view.house.setCleaningMoment(false);
  view.markers({ cleaner_01: { job_status: "running", in_use: true } });
  view.draw(100);
  const cleaner = view.scene.getObjectByName("cleaner_body");
  const dock = cleaner.position.toArray();

  view.house.setCleaningMoment(true);
  view.draw(950);
  assert.notDeepEqual(cleaner.position.toArray(), dock);
  view.house.setCleaningMoment(false);
  view.draw(1700);
  assert.deepEqual(cleaner.position.toArray(), dock);
  view.house.setCleaningMoment(true);
  view.draw(2550);
  assert.notDeepEqual(cleaner.position.toArray(), dock);
});

test("schedule end walks guests out once, then shuts the door", t => {
  const view = houseHarness(t, { timelineInsets: true });
  view.markers({}, { guests: { guestArrival: "arrival", guestCount: "2" } });
  view.draw(5000);
  const guests = view.scene.getObjectByName("house_guests");
  const door = view.scene.getObjectByName("entrance_door");
  assert.equal(guests.children.length, 2);
  const from = guests.children[0].position.clone();
  const departure = { id: "end", arrival: "arrival", count: 2 };
  view.house.setGuestDeparture(departure);
  view.draw(7200);
  assert.equal(guests.children.length, 2);
  assert.ok(guests.children[0].position.x < from.x);
  assert.ok(door.rotation.y < -1);
  view.markers({}, { signals: ["empty"] });
  view.house.setGuestDeparture(departure);
  view.draw(9600);
  assert.equal(guests.children.length, 0);
  assert.equal(door.rotation.y, 0);
  view.house.setGuestDeparture(departure);
  view.draw(10000);
  assert.equal(guests.children.length, 0);
  view.house.setGuestDeparture(null);
  view.house.setGuestDeparture(departure);
  assert.equal(guests.children.length, 2);
});

test("the guest card and number follow the guests in the living room", (t) => {
  const view = houseHarness(t, { width: 1038, height: 550, timelineInsets: true });
  view.markers({ light_01: { power: true } }, {
    signals: [{ signal: "presence", changeOrder: "12" }, { signal: "package", changeOrder: "11" }],
    guests: { guestArrival: "arrival", guestCount: "3" },
    inventory: { light_01: { sceneZone: "living_room", roomLabel: "living_room" } },
    dataset: { worldEpoch: "test", worldRevision: "12", episodeChanges: JSON.stringify({ episode: "ep",
      entries: [{ id: "entrance", order: 11, after: "택배" }, { id: "entrance", order: 12, after: "손님 있음" }],
    }) },
  });
  view.house.setInsetOrders([12], [[11]]);
  view.draw(2500);
  const button = view.stage.children.find(({ className }) => className === "house-insets").children[0];
  assert.match(button.getAttribute("aria-label"), /손님 · 거실 · 손님 있음/);
  const inset = view.renders.find(({ scissor }) => scissor);
  const guests = view.scene.getObjectByName("house_guests");
  const { min, max } = projectedMeshes(guests, inset.camera);
  assert.ok(min.x > -1 && max.x < 1 && min.y > -1 && max.y < 1);
  const mark = view.stage.children.find(({ className }) => className === "house-inset-numbers").children[0];
  const center = guests.children.reduce((mean, guest) => mean.add(guest.position), new Vector3())
    .multiplyScalar(1 / guests.children.length);
  center.y = 1;
  center.project(view.camera);
  assert.ok(Math.abs(parseFloat(mark.style.left) - (1 + center.x) * 1038 / 2) < 1);
});

test("selecting a fridge inset frames the notice and the shell's kitchen scene props", (t) => {
  const view = houseHarness(t, { width: 1038, height: 550 });
  const world = revision => ({ worldEpoch: "world", worldRevision: String(revision) });
  assert.ok(view.house.setScene({ slots: [
    { slot: "cream", anchor: "kitchen", params: { placement: "counter" } },
  ] }).ok);
  view.markers({ fridge_01: { show_notice: null } }, { dataset: world(1) });
  view.draw(100);
  view.markers({ fridge_01: { show_notice: "차갑게 두세요." } }, {
    dataset: world(2), captions: { fridge_01: "차갑게 두세요." },
  });
  view.draw(600);
  const insetLayer = view.stage.children.find(({ className }) => className === "house-insets");
  insetLayer.children[0].onclick();
  view.draw(1100);
  for (const [name, minPixels] of [["fridge_notice", 9], ["cream", 28]]) {
    const model = view.scene.getObjectByName(name);
    const { min, max } = projectedMeshes(model, view.camera);
    assert.ok(min.x > -1 && max.x < 1 && min.y > -1 && max.y < 1, name);
    assert.ok((max.y - min.y) * 550 * .75 / 2 >= minPixels, name);
  }
});

test("the fridge shows a full notice on its portrait panel and clears it when removed", t => {
  const view = houseHarness(t);
  const id = "fridge_01";
  const text = "딸기는 씻지 말고 키친타월을 깔아 냉장 보관하고, 토요일 꾸미기 직전에 씻어 주세요.";
  view.markers({ [id]: { show_notice: text } });
  view.draw(100);
  const screen = view.scene.getObjectByName("fridge_notice");
  assert.ok(screen.geometry.parameters.height > 2 * screen.geometry.parameters.width);
  const canvas = screen.material.map.image;
  assert.match(canvas.textDraws.map(({ text }) => text).join(" "), /딸기는 씻지 말고.*토요일 꾸미기 직전에 씻어 주세요\./u);
  assert.doesNotMatch(canvas.textDraws.map(({ text }) => text).join(" "), /…/u);
  const count = canvas.textDraws.length;
  view.markers({ [id]: { show_notice: null } });
  assert.equal(canvas.textDraws.length, count);
  assert.equal(canvas.calls.at(-1)[0], "fill");
});

test("the fridge places an observed ingredient heading above the matching notice", t => {
  const view = houseHarness(t);
  const text = "소금물에 담고 검은 봉지를 덮어 냉장고에서 해감해 주세요.";
  view.markers({ fridge_01: { show_notice: text } });
  view.draw(100);
  const canvas = view.scene.getObjectByName("fridge_notice").material.map.image;
  const initialDraws = canvas.textDraws.length;

  view.house.setFridgeNoticeItems(new Map([[text, "바지락"]]));
  const draws = canvas.textDraws.slice(initialDraws);
  const heading = draws.findIndex(line => line.text === "바지락");
  assert.ok(heading >= 0);
  assert.ok(draws[heading].y < draws[heading + 1].y);
  assert.ok(canvas.calls.some(([kind, color]) => kind === "fill" && color === "#778673"));
  assert.equal(draws.slice(heading + 1).map(line => line.text).join(" "), text);

  const updated = canvas.textDraws.length;
  view.markers({ fridge_01: { show_notice: "차갑게 두세요." } });
  assert.equal(canvas.textDraws.slice(updated).map(line => line.text).join(" "), "차갑게 두세요.");
});

test("unmatched TV art and music show the received text", t => {
  const view = houseHarness(t, { timelineInsets: true });
  const label = "민트색 추상 수채화";
  const music = "복도에서 흘러오는  리듬\n신나는 연주";
  view.markers({ display_01: { ai_wallpaper: label }, speaker_01: { play_music: music } });
  view.draw(100);
  const screen = view.scene.getObjectByName("tv_screen");
  const canvas = screen.material.map.image;
  assert.equal(canvas.textDraws.at(-1).text, label);
  assert.equal(canvas.textDraws.at(-1).align, "center");
  assert.ok(!canvas.calls.some(([kind]) => kind === "image"));
  const tag = view.stage.children.find(({ className }) => className?.includes("house-speaker-tag"));
  assert.equal(tag.hidden, false);
  assert.equal(tag.children.at(-1).textContent, music);
  assert.equal(tag.children[0].hidden, true);
});

test("the speaker tag and inset prefer the current track over the Spotify search pick", t => {
  const view = houseHarness(t, { width: 1038, height: 550 });
  const id = "speaker_01";
  const request = "신나는 동요를 틀어 주세요.";
  const pick = { name: "신나는 동요 모음", cover_url: "https://example.test/playlist" };
  const track = { name: "첫 곡", artists: "지아, 친구들", cover_url: "https://i.scdn.co/image/album" };
  const world = revision => ({ worldEpoch: "world", worldRevision: String(revision) });
  view.markers({ [id]: { power: false } }, { dataset: world(1) });
  const update = (metadata, power = true) => view.markers({ [id]: { play_music: request, power } }, {
    dataset: world(power ? 2 : 3), captions: { [id]: request }, inventory: { [id]: metadata },
  });
  update({ speakerTrack: JSON.stringify(pick), nowPlaying: JSON.stringify(track) });
  view.draw(100);
  const tag = view.stage.children.find(({ className }) => className?.includes("house-speaker-tag"));
  const [inset] = view.stage.children.find(({ className }) => className === "house-insets").children;
  const insetTrack = inset.children.find(({ className }) => className?.includes("house-inset-track"));
  for (const node of [tag, insetTrack]) {
    assert.equal(node.hidden, false);
    assert.equal(node.children[0].hidden, false);
    assert.equal(node.children[1].src, track.cover_url);
    assert.equal(node.children[2].textContent, "첫 곡 · 지아, 친구들");
  }

  update({ speakerTrack: JSON.stringify(pick) });
  view.draw(200);
  for (const node of [tag, insetTrack]) {
    assert.equal(node.children[1].src, pick.cover_url);
    assert.equal(node.children[2].textContent, pick.name);
  }
  update({});
  view.draw(300);
  for (const node of [tag, insetTrack]) {
    assert.equal(node.children[0].hidden, true);
    assert.equal(node.children[1].hidden, true);
    assert.equal(node.children[2].textContent, request);
  }
  update({}, false);
  view.draw(400);
  assert.equal(tag.hidden, true);
  assert.equal(insetTrack.hidden, true);
});

test("the TV and fridge door display bypass the active room wash and keep their canvas colors", (t) => {
  const view = houseHarness(t);
  view.markers({
    display_01: { play_mood: { scene: "kids_party" } },
    light_01: { power: true, color: { hue: 330, saturation: 45, brightness: 70 } },
    fridge_01: { show_notice: "차갑게 두세요." },
  });
  view.draw(1200);
  assert.equal(view.scene.getObjectByName("cove_strip").visible, true);
  const compile = (material) => {
    const shader = { uniforms: {}, vertexShader: "#include <worldpos_vertex>", fragmentShader: "#include <opaque_fragment>" };
    material.onBeforeCompile(shader);
    return shader;
  };
  const bezel = view.scene.getObjectByName("display_01").children[0];
  assert.equal(compile(bezel.material).uniforms.livingLevel.value, .7);
  assert.match(compile(bezel.material).fragmentShader, /outgoingLight = mix/);
  const screens = ["tv_screen", "fridge_notice"].map((name) => view.scene.getObjectByName(name));
  const materials = screens.map(({ material }) => material);
  view.house.setPresentation(new Map([["display_01", { resting: true }], ["fridge_01", { resting: true }]]));
  for (const [index, screen] of screens.entries()) {
    const { material } = screen;
    assert.equal(material, materials[index]);
    assert.equal(material.isMeshBasicMaterial, true);
    assert.equal(material.color.getHexString(), "ffffff");
    assert.equal(material.map.colorSpace, SRGBColorSpace);
    assert.equal(material.toneMapped || material.fog || screen.castShadow || screen.receiveShadow, false);
    assert.deepEqual(compile(material).uniforms, {});
    assert.equal(compile(material).fragmentShader, "#include <opaque_fragment>");
  }
});

test("the viewer fits the house at desktop and phone widths and keeps labels clear of the table", (t) => {
  const sizes = {
    entrance: [134, 28], display_01: [142, 73], light_01: [130, 73], cooktop_01: [110, 73],
    fridge_01: [168, 73], oven_01: [188, 73], plug_kettle: [116, 73], cleaner_01: [85, 45],
    purifier_01: [84, 45], styler_01: [110, 45],
  };
  const view = houseHarness(t, { viewer: true });
  for (const [width, height] of [[1470, 824], [1226, 662], [372, 261]]) {
    Object.assign(view.stage, { clientWidth: width, clientHeight: height });
    view.house.resize();
    view.draw(100);
    const { camera } = view;
    const right = MAIN_ROOMS.kitchen.x[1];
    const outline = [[-6.8, -.43, 3.975], [right, -.43, -3.975], [-6.72, 2.73, -3.96], [right, -.43, 3.975]]
      .map(point => new Vector3(...point).project(camera));
    assert.ok(outline.every(({ x, y }) => Math.abs(x) < 1 && Math.abs(y) < 1));
    assert.ok(outline[1].x - outline[0].x > 1.7);
    if (width < 720) continue;
    const { anchors, ...clearance } = projectHouseLabels(camera, width, height, null, true);
    const markers = Object.entries(sizes).map(([id, [width, height]]) => ({
      id, ...anchors[id], width, height, required: !["purifier_01", "styler_01"].includes(id),
    }));
    const labels = layoutViewerLabels(markers, width, height, clearance);
    assert.equal(labels.length, markers.length);
    for (const [index, label] of labels.entries()) {
      assert.ok(label.top >= 54 && label.bottom <= height - 8);
      assert.ok(label.left >= 8 && label.right <= width - 8);
      for (const obstacle of [...Object.values(clearance), ...labels.slice(index + 1)]) {
        assert.ok(label.right <= obstacle.left || obstacle.right <= label.left ||
          label.bottom <= obstacle.top || obstacle.bottom <= label.top, label.id);
      }
    }
  }
});
