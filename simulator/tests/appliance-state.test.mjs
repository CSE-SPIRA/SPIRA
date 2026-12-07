import assert from "node:assert/strict";
import test from "node:test";
import { shortDisplayText } from "../spira_simulator/ui/house/appliance-state.js";
import { fridgeNoticeFood, fridgeNoticeLabel } from "../spira_simulator/ui/house/fridge-notice.js";
import { houseHarness, projectedMeshes } from "./house-fixture.mjs";

const model = (view, name) => view.scene.getObjectByName(name);
const color = (view, name) => model(view, name).material.color.getHexString();
const visible = (view, name) => model(view, name).visible;
const screen = (view, name) => model(view, name).material.map.image.calls;
const text = (view, name) => screen(view, name).filter(([kind]) => kind === "text").at(-1)?.[1];

test("the boiler shows heat setpoint, away, and a blank off display", t => {
  const view = houseHarness(t);
  const inventory = { boiler_01: { deviceType: "boiler", sceneZone: "utility", roomLabel: "다용도실" } };
  const show = (mode, target_temp) => view.markers({ boiler_01: { mode, target_temp } }, { inventory });
  show("heat", 22);
  view.draw(100);
  assert.equal(text(view, "boiler_display"), "22°C");
  assert.equal(color(view, "boiler_indicator"), "edc178");
  show("heat", 26);
  assert.equal(text(view, "boiler_display"), "26°C");
  show("away", 26);
  assert.equal(text(view, "boiler_display"), "외출");
  assert.equal(color(view, "boiler_indicator"), "8b9ce1");
  const drawn = screen(view, "boiler_display").length;
  show("off", 26);
  assert.deepEqual(screen(view, "boiler_display").slice(drawn), [["fill", "#202421"]]);
  assert.equal(color(view, "boiler_indicator"), "514a47");
});

test("the three plugs light independently", t => {
  const view = houseHarness(t);
  const show = (kettle, living, coffee) => view.markers({
    plug_kettle: { power: kettle }, plug_living: { power: living }, plug_coffee: { power: coffee },
  });
  show(true, false, true);
  view.draw(100);
  const plugs = ["plug_kettle", "plug_living", "plug_coffee"].map(id =>
    model(view, id).getObjectByName("plug_indicator").material);
  const plugPower = () => plugs.map(led => led.emissiveIntensity > 0);
  assert.deepEqual(plugPower(), [true, false, true]);
  show(true, true, false);
  assert.deepEqual(plugPower(), [true, true, false]);
  show(false, true, false);
  assert.deepEqual(plugPower(), [false, true, false]);
  show(false, false, false);
  assert.deepEqual(plugPower(), [false, false, false]);
});

test("body text uses one measured line and truncates at a grapheme boundary", () => {
  const ctx = { measureText: value => ({ width: [...value].length }) };
  assert.equal(shortDisplayText(ctx, "  울\n 코스 ", 5), "울 코스");
  assert.equal(shortDisplayText(ctx, "한글 표시", 3), "…");
  assert.equal(shortDisplayText(ctx, "한글 표시", 4), "한…");
  assert.equal(shortDisplayText(ctx, "가나다", 0), "");
});

test("a long course fits the appliance display and stays complete in the inset title", t => {
  const view = houseHarness(t, { textWidth: value => [...value].length * 40 });
  const course = "시간을 조절하는 섬세한 의류 세탁 코스";
  const caption = `${course} 코스 · 대기`;
  view.markers({ washer_01: {} }, {
    dataset: { worldEpoch: "world", worldRevision: "1" },
    captions: { washer_01: "대기 설정 없음" },
  });
  view.markers({ washer_01: { course } }, {
    dataset: { worldEpoch: "world", worldRevision: "2" },
    captions: { washer_01: caption },
  });
  view.draw(100);
  assert.deepEqual(screen(view, "washer_display").filter(([kind]) => kind === "text"),
    [["text", "시간을 조절하는…"]]);
  const [inset] = view.stage.children.find(node => node.className === "house-insets").children;
  assert.equal(inset.title.split("\n")[0], `대기 설정 없음 → ${caption}`);
});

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

test("the standalone TV renders mood and wallpaper through the same templates, then turns black", t => {
  const view = houseHarness(t, { width: 1534, height: 796 });
  const observe = (revision, values) => view.markers({ display_01: values }, {
    dataset: { worldEpoch: "world", worldRevision: String(revision) },
    captions: { display_01: values.ai_wallpaper ? `배경화면 · ${values.ai_wallpaper}` : "꺼짐" },
  });

  observe(1, { play_mood: null });
  view.draw(100);
  const canvas = screen(view, "tv_screen");
  assert.deepEqual(canvas.at(-1), ["fill", "#000000"]);
  observe(2, { play_mood: { scene: "kids_party" } });
  const birthday = view.images.at(-1);
  assert.match(decodeURIComponent(birthday.src), /id="kids-party-dome"/u);
  view.load(birthday);
  assert.deepEqual(canvas.slice(-3).filter(([kind]) => kind !== "fill"), [["image", birthday.src], ["text", "어린이 파티"]]);

  const wallpaper = "지우의 일곱 번째 생일";
  observe(3, { ai_wallpaper: wallpaper });
  view.draw(200);
  assert.equal(view.images.at(-1), birthday);
  assert.deepEqual(canvas.slice(-3).filter(([kind]) => kind !== "fill"), [["image", birthday.src], ["text", wallpaper]]);
  const texture = model(view, "tv_screen").material.map.image;
  const label = texture.textDraws.at(-1);
  assert.equal(label.align, "left");
  assert.ok(label.x < texture.width * .1 && label.y > texture.height * .8);
  const [inset] = view.stage.children.find(node => node.className === "house-insets").children;
  assert.match(inset.children[0].children[0].textContent, /배경화면 · 지우의 일곱 번째 생일/u);
  const bezel = model(view, "display_01").children[0];
  const shader = { uniforms: {}, vertexShader: "", fragmentShader: "" };
  bezel.material.onBeforeCompile(shader);
  assert.ok(shader.uniforms.tvLevel.value > 0);

  observe(4, { ai_wallpaper: "느린 오후" });
  assert.match(decodeURIComponent(view.images.at(-1).src), /id="window-view"/u);
  observe(5, { ai_wallpaper: wallpaper });
  assert.deepEqual(canvas.slice(-3).filter(([kind]) => kind !== "fill"), [["image", birthday.src], ["text", wallpaper]]);
  observe(6, { ai_wallpaper: wallpaper, power: false });
  assert.deepEqual(canvas.at(-1), ["fill", "#000000"]);
  assert.equal(shader.uniforms.tvLevel.value, 0);
});

test("an unmatched wallpaper wraps the original prompt on the TV and preserves it in the inset title", t => {
  const textWidth = (value, font) => value.length * Number(/(\d+)px/.exec(font)?.[1]);
  const view = houseHarness(t, { textWidth });
  const wallpaper = "주방과 거실에 어울리는\n민트색과 은색의 추상 수채화로 화면을 채워 주세요";
  const caption = `배경화면 · ${wallpaper}`.replace("\n", " ");
  view.markers({ display_01: {} }, { dataset: { worldEpoch: "world", worldRevision: "1" } });
  view.markers({ display_01: { ai_wallpaper: wallpaper } }, {
    dataset: { worldEpoch: "world", worldRevision: "2" }, captions: { display_01: caption },
  });
  view.draw(100);
  const texture = model(view, "tv_screen").material.map.image;
  assert.ok(texture.textDraws.length > 1);
  assert.equal(texture.textDraws.map(({ text }) => text).join(" "), wallpaper.replace("\n", " "));
  assert.ok(texture.textDraws.every(({ text, font }) => textWidth(text, font) <= texture.width * .84));
  const [inset] = view.stage.children.find(node => node.className === "house-insets").children;
  assert.equal(inset.title.split("\n")[0], caption);
});

test("speaker lights its indicator and scales static reduced-motion notes with volume", t => {
  const view = houseHarness(t, { reducedMotion: true, width: 1534, height: 796 });
  const reading = { play_music: "가족 모임 음악", power: true };
  view.markers({ speaker_01: { ...reading, percent: 20 } });
  view.draw(100);
  const notes = model(view, "speaker_notes");
  assert.equal(notes.visible, true);
  assert.equal(color(view, "speaker_led"), "fff1be");
  const size = notes.children[0].scale.x;
  const positions = notes.children.map(note => note.position.toArray());
  view.house.resize();
  view.draw(150);
  assert.deepEqual(notes.children.map(note => note.position.toArray()), positions);
  view.markers({ speaker_01: { ...reading, percent: 85 } });
  view.draw(200);
  assert.ok(notes.children[0].scale.x > size);
  view.markers({ speaker_01: { ...reading, power: false } });
  view.draw(300);
  assert.equal(notes.visible, false);
  assert.equal(color(view, "speaker_led"), "342c27");
  view.markers({ speaker_01: { power: true, percent: 85 } });
  view.draw(400);
  assert.equal(notes.visible, false);
  assert.equal(color(view, "speaker_led"), "342c27");
});

test("playing notes rise out in front of the speaker and project at overview scale", t => {
  const width = 1534, height = 796;
  const view = houseHarness(t, { width, height });
  view.markers({ speaker_01: { play_music: "가족 모임 음악", percent: 20 }, oven_01: {} });
  view.draw(100);
  const notes = model(view, "speaker_notes");
  const led = model(view, "speaker_led");
  const first = notes.children[0];
  const bottom = first.position.y;
  view.draw(300);
  assert.ok(first.position.y > bottom);
  for (const note of notes.children) {
    assert.ok(note.position.z > led.position.z);
    const bounds = projectedMeshes(note, view.camera);
    assert.ok((bounds.max.y - bounds.min.y) * height / 2 >= 12);
  }
  const bounds = projectedMeshes(led, view.camera);
  assert.ok((bounds.max.y - bounds.min.y) * height / 2 >= 8);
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

test("standby appliances show a reservation with hours and animate only observed jobs", t => {
  const view = houseHarness(t);
  const standby = {
    styler_01: { course_standby: { course: "셔츠", finish_in_hours: 3 } },
    washer_01: { course: "울", finish_in_hours: 12 },
    dishwasher_01: { course: "절약", start_in_hours: 4 },
    rice_cooker_01: { menu: "현미", finish_in_hours: 1 },
  };
  view.markers(standby, { planned: true });
  view.draw(100);
  for (const [name, value] of Object.entries({
    styler_display: "예약 3h", washer_display: "예약 12h",
    dishwasher_display: "예약 4h", rice_cooker_display: "예약 1h",
  })) {
    assert.equal(text(view, name), value);
    assert.ok(screen(view, name).some(([kind]) => kind === "stroke"), name);
  }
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

test("clearing a washer reservation leaves the course and removes the reservation mark", t => {
  const view = houseHarness(t);
  const observe = (revision, finish_in_hours, caption) => view.markers({
    washer_01: { course: "울", finish_in_hours },
  }, {
    dataset: { worldEpoch: "world", worldRevision: String(revision) },
    captions: { washer_01: `울 코스 · ${caption}` },
  });
  observe(1, 0, "대기");
  view.draw(100);
  const draws = screen(view, "washer_display");
  assert.equal(text(view, "washer_display"), "울");
  assert.ok(!draws.some(([kind]) => kind === "stroke"));
  observe(2, 12, "12시간 후 완료");
  view.draw(200);
  const [inset] = view.stage.children.find(node => node.className === "house-insets").children;
  assert.equal(inset.children[0].children[0].textContent, "대기 → 12시간 후 완료");
  assert.deepEqual(draws.slice(-2), [["stroke"], ["text", "예약 12h"]]);

  observe(3, 0, "대기");
  assert.deepEqual(draws.slice(-2), [["fill", "#202421"], ["text", "울"]]);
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

test("fridge notice matches food names from the item vocabulary with common suffixes", () => {
  assert.equal(fridgeNoticeFood("딸기는 씻지 마세요.")?.icon, "strawberry");
  assert.equal(fridgeNoticeFood("동물성 휘핑크림을 냉장 보관해요.")?.icon, "cream");
  assert.equal(fridgeNoticeFood("컵케이크믹스는 건조한 곳에 두세요.")?.icon, "cake_mix");
  assert.equal(fridgeNoticeFood("설향 딸기와 우유를 보관해요.")?.icon, "strawberry");
  assert.equal(fridgeNoticeFood("바지락은 냉장 보관해요.")?.icon, "fish");
  assert.equal(fridgeNoticeFood("세탁 세제와 산딸기향 가공품")?.icon, undefined);
  assert.equal(fridgeNoticeFood("냉장고에 넣어요.")?.icon, undefined);
  assert.equal(fridgeNoticeLabel("사흘 뒤에는 냉동해 주세요."), "냉동 보관");
  assert.equal(fridgeNoticeLabel("상온에 두세요."), "실온 보관");
  assert.equal(fridgeNoticeLabel("씻지 마세요."), "보관 안내");
});

test("a fridge notice lights the door and shows full text with its matching food icon", t => {
  const view = houseHarness(t, { textWidth: value => [...value].length * 40 });
  const notice = "딸기는 씻지 말고\n냉장고에 넣어 주세요.";
  const observe = (revision, value, entries) => view.markers({ fridge_01: { show_notice: value } }, {
    dataset: { worldEpoch: "world", worldRevision: String(revision),
      episodeChanges: JSON.stringify({ episode: "episode-a", entries }) },
    captions: { fridge_01: value ?? "평소 화면" },
  });
  observe(1, null, []);
  view.draw(100);
  assert.equal(color(view, "fridge_notice_led"), "514a47");
  const entry = { id: "fridge_01", order: 2, at: "20:45", before: "평소 화면", after: notice, afterNotice: notice };
  observe(2, notice, [entry]);
  view.draw(200);
  const display = model(view, "fridge_notice");
  assert.ok(display.geometry.parameters.width >= .55 && display.geometry.parameters.height >= .35);
  const noticeText = (calls) => calls.filter(([kind]) => kind === "text").map(([, text]) => text).join(" ");
  assert.equal(noticeText(screen(view, "fridge_notice")), `딸기 ${notice.replace("\n", " ")}`);
  assert.equal(color(view, "fridge_notice_led"), "edc178");
  const icon = view.images.at(-1);
  assert.match(decodeURIComponent(icon.src), /viewBox="107 229 146 146"/);
  const beforeIcon = screen(view, "fridge_notice").length;
  view.load(icon);
  const withIcon = screen(view, "fridge_notice").slice(beforeIcon);
  assert.deepEqual(withIcon.filter(([kind]) => kind === "image"), [["image", icon.src]]);
  assert.equal(noticeText(withIcon), `딸기 ${notice.replace("\n", " ")}`);
  const [inset] = view.stage.children.find(node => node.className === "house-insets").children;
  assert.equal(inset.children[0].children[0].textContent, "평소 화면 → 딸기는 씻지 말고 냉장고에 넣어 주세요.");
  const strip = view.stage.children.find(node => node.className === "house-order-strip");
  assert.match(strip.children[0].children[2].textContent, /평소 화면 → 냉장 보관$/);

  const drawn = screen(view, "fridge_notice").length;
  observe(3, null, [entry,
    { id: "fridge_01", order: 3, at: "20:46", before: notice, beforeNotice: notice, after: "평소 화면" },
  ]);
  assert.deepEqual(screen(view, "fridge_notice").slice(drawn), [["fill", "#202421"]]);
  assert.equal(color(view, "fridge_notice_led"), "514a47");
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
