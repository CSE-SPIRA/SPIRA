import assert from "node:assert/strict";
import test from "node:test";
import { houseHarness } from "./house-fixture.mjs";

const model = (view, name) => view.scene.getObjectByName(name);
const color = (view, name) => model(view, name).material.color.getHexString();
const visible = (view, name) => model(view, name).visible;
const screen = (view, name) => model(view, name).material.map.image.calls;
const text = (view, name) => screen(view, name).filter(([kind]) => kind === "text").at(-1)?.[1];

test("light reads World brightness independently from tint and respects power", t => {
  const view = houseHarness(t, { reducedMotion: true });
  const inventory = { light_01: { displayBrightness: "35" } };
  const colorValue = { hue: 60, saturation: 50, brightness: 70 };
  view.markers({ light_01: { color: colorValue, percent: 35, power: true } }, { inventory });
  view.draw(100);
  const lamp = view.scene.children.find(node => node.isPointLight);
  assert.equal(lamp.intensity, 84 * .35);
  assert.equal(lamp.color.getHexString(), "ffff80");
  view.markers({ light_01: { color: { kelvin: 6500 }, percent: 20, power: true } });
  view.draw(200);
  assert.equal(lamp.intensity, 84 * .20);
  assert.equal(lamp.color.getHexString(), "fff9fb");
  view.markers({ light_01: { color: colorValue, power: false } });
  view.draw(300);
  assert.equal(lamp.intensity, 0);
});

test("TV wallpaper uses a muted background and room spill and leaves the prompt out of the screen", t => {
  const view = houseHarness(t);
  view.markers({ display_01: { play_mood: null, ai_wallpaper: "벽지 문구" } });
  view.draw(100);
  const canvas = screen(view, "tv_screen");
  assert.deepEqual(canvas.at(-1), ["fill", "#6c817e"]);
  assert.ok(!canvas.some(([kind]) => kind === "text" || kind === "image"));
  const bezel = model(view, "display_01").children[0];
  const shader = { uniforms: {}, vertexShader: "", fragmentShader: "" };
  bezel.material.onBeforeCompile(shader);
  assert.ok(shader.uniforms.tvLevel.value > 0);
  view.markers({ display_01: { play_mood: null, ai_wallpaper: "" } });
  assert.deepEqual(canvas.at(-1), ["fill", "#08090a"]);
  assert.equal(shader.uniforms.tvLevel.value, 0);
});

test("speaker uses play_music and percent for the LED and note size and darkens on off", t => {
  const view = houseHarness(t, { reducedMotion: true });
  const reading = { play_music: "가족 모임 음악", power: true };
  view.markers({ speaker_01: { ...reading, percent: 20 } });
  view.draw(100);
  const notes = model(view, "speaker_notes");
  assert.equal(notes.visible, true);
  assert.equal(color(view, "speaker_led"), "ffcd99");
  const size = notes.children[0].scale.x;
  view.markers({ speaker_01: { ...reading, percent: 85 } });
  view.draw(200);
  assert.ok(notes.children[0].scale.x > size);
  view.markers({ speaker_01: { ...reading, power: false } });
  view.draw(300);
  assert.equal(notes.visible, false);
  assert.equal(color(view, "speaker_led"), "514a47");
});

test("purifier and air conditioner use World level for airflow, and mode for indicators", t => {
  const view = houseHarness(t);
  const aircon = { mode: "cool", target_temp: 24, power_save: true, level: "high" };
  view.markers({
    purifier_01: { power: true, mode: "sleep", level: "low" }, aircon_01: aircon,
  });
  view.draw(100);
  assert.equal(color(view, "purifier_ring"), "789fe9");
  assert.equal(color(view, "aircon_led"), "5fb8ff");
  assert.equal(text(view, "aircon_display"), "24°");
  assert.ok(screen(view, "aircon_display").some(([kind]) => kind === "stroke"));
  const purifierAir = model(view, "purifier_airflow");
  const airconAir = model(view, "aircon_airflow");
  const lowY = purifierAir.children[0].position.y;
  const airconY = airconAir.children[0].position.y;
  view.draw(200);
  assert.ok(purifierAir.children[0].position.y > lowY);
  assert.ok(airconAir.children[0].position.y < airconY);

  const resetAir = view => model(view, "purifier_airflow").children[0].position.y;
  view.markers({ purifier_01: { power: true, mode: "deodorize", level: "high" }, aircon_01: aircon });
  view.draw(300);
  assert.equal(color(view, "purifier_ring"), "d4a8ef");
  assert.ok(resetAir(view) - .74 > lowY - .74);

  view.markers({ purifier_01: { mode: "sleep", power: false }, aircon_01: { ...aircon, mode: "off" } });
  view.draw(400);
  assert.equal(purifierAir.visible || airconAir.visible, false);
  assert.equal(color(view, "purifier_ring"), "514a47");
  assert.equal(color(view, "aircon_led"), "c9c3b7");
  assert.deepEqual(screen(view, "aircon_display").at(-1), ["fill", "#202421"]);
});

test("standby appliances paint their own timers and animate only observed jobs", t => {
  const view = houseHarness(t);
  const standby = {
    styler_01: { course_standby: { course: "셔츠", finish_in_hours: 3 } },
    washer_01: { course: "울", finish_in_hours: 2 },
    dishwasher_01: { course: "절약", start_in_hours: 4 },
    rice_cooker_01: { menu: "현미", finish_in_hours: 1 },
  };
  view.markers(standby, { planned: true });
  view.draw(100);
  for (const [name, value] of Object.entries({
    styler_display: "셔츠 · 3:00", washer_display: "울 · 2:00",
    dishwasher_display: "절약 · 4:00", rice_cooker_display: "현미 · 1:00",
  })) assert.equal(text(view, name), value);
  for (const name of ["styler_led", "washer_led", "dishwasher_led", "rice_cooker_led"]) {
    assert.equal(color(view, name), "edc178");
  }
  const drum = model(view, "washer_drum");
  assert.equal(drum.rotation.z, 0);
  assert.equal(visible(view, "dishwasher_floor_light"), false);
  assert.equal(visible(view, "rice_cooker_steam"), false);

  view.markers(Object.fromEntries(Object.entries(standby).map(([id, values]) =>
    [id, { ...values, in_use: true, job_status: "running" }])));
  view.draw(300);
  assert.notEqual(drum.rotation.z, 0);
  assert.equal(color(view, "styler_led"), "75deab");
  assert.equal(visible(view, "dishwasher_floor_light"), true);
  assert.equal(visible(view, "rice_cooker_steam"), true);
  view.markers(standby);
  view.draw(500);
  assert.equal(visible(view, "dishwasher_floor_light"), false);
  assert.equal(visible(view, "rice_cooker_steam"), false);
});

test("oven and fridge pair their observed displays with a mode or freeze icon", t => {
  const view = houseHarness(t);
  const preset = { temp_c: 180, minutes: 20, cook_mode: "grill" };
  const reading = { oven_01: { preset }, fridge_01: { show_notice: "차갑게 두세요." } };
  view.markers(reading);
  view.draw(100);
  assert.equal(text(view, "oven_screen"), "180° · 20분");
  assert.ok(screen(view, "oven_screen").some(([kind]) => kind === "stroke"));
  assert.equal(model(view, "oven_window").material.emissiveIntensity, 0);
  assert.equal(text(view, "fridge_notice"), "차갑게 두세요.");
  const freezer = screen(view, "freezer_display");
  assert.equal(freezer.some(([kind]) => kind === "stroke"), false);
  view.markers({
    oven_01: { preset, job_status: "running" },
    fridge_01: { ...reading.fridge_01, super_freeze: true },
  });
  view.draw(200);
  assert.ok(model(view, "oven_window").material.emissiveIntensity > 0);
  assert.deepEqual(freezer.at(-1), ["stroke"]);
});

test("cleaner follows the observed room; cooktop and plug use only their indicator state", t => {
  const view = houseHarness(t);
  const values = { cleaner_01: { clean: { room: "주방" }, job_status: "running" },
    cooktop_01: { child_lock: true }, plug_kettle: { power: true } };
  view.markers(values);
  view.draw(400);
  const cleaner = model(view, "cleaner_body");
  assert.ok(cleaner.getWorldPosition(cleaner.position.clone()).x > 1.48);
  const plug = model(view, "plug_kettle").children[1].material;
  assert.ok(plug.emissiveIntensity > 0);
  const hob = model(view, "cooktop_01");
  assert.ok(hob.children[4].visible);
  view.markers({ ...values, cooktop_01: { child_lock: false }, plug_kettle: { power: false } });
  view.draw(500);
  assert.equal(hob.children[4].visible, false);
  assert.equal(plug.emissiveIntensity, 0);
});
