import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { TV_SCENES } from "../../simulator/spira_simulator/ui/house/house.js";
import { FRIDGE_ICONS, createFridgePanel, fridgeValues, renderFridge } from "../ui/artwork/fridge.js";
import { previewGallery } from "../ui/artwork/gallery.js";
import { MOTIFS } from "../ui/artwork/motifs.js";
import { PALETTES } from "../ui/artwork/palettes.js";
import { TV_DEFAULTS, tvReading, tvValues, renderTv } from "../ui/artwork/tv.js";

const lists = JSON.parse(readFileSync(new URL("../tag-lists.json", import.meta.url)));
const itemTypes = JSON.parse(readFileSync(new URL("../ui/item-types.json", import.meta.url)));

test("TV rules prefer supplied codes, then map Korean and English keywords", () => {
  for (const scene of Object.keys(TV_DEFAULTS)) {
    assert.equal(tvReading({ play_mood: { scene } }).template, scene);
  }
  for (const [label, template] of [
    ["어린이 생일 파티", "kids_party"], ["Movie night", "cinema"], ["축하 파티", "party"],
  ]) {
    assert.deepEqual(tvReading({ ai_wallpaper: label }), { template, label, command: "ai_wallpaper" });
  }
  assert.equal(tvReading({ play_mood: { scene: "cinema" }, ai_wallpaper: "어린이 생일" }).template, "cinema");
  assert.equal(tvReading({ play_mood: { mood: "party" } }).template, "party");
  assert.equal(tvReading({ play_mood: { scene: "Friday film" } }).template, "cinema");
  assert.equal(tvReading({ ai_wallpaper: "Movie night", power: false }), undefined);
  assert.equal(tvReading({ ai_wallpaper: " " }), undefined);
  assert.deepEqual(tvReading({ ai_wallpaper: "민트색 추상 수채화" }), {
    template: undefined, label: "민트색 추상 수채화", command: "ai_wallpaper",
  });
});

test("calm wallpaper uses daylight by default and keeps the moon for night keywords", () => {
  const artwork = reading => renderTv(tvValues(reading.template, undefined, reading.daylight));
  const night = artwork(tvReading({ play_mood: { scene: "calm" } }));
  const wallpaper = label => tvReading({ ai_wallpaper: label });
  const day = artwork(wallpaper("아침 햇살이 내려오는 숲"));
  assert.equal(tvValues("calm", undefined, true).palette, TV_DEFAULTS.calm.palette);
  assert.match(day, /id="calm-sun"/u);
  assert.doesNotMatch(day, /M64 14A37 37/u);
  assert.match(night, /M64 14A37 37/u);
  for (const label of ["아침 햇살이 내려오는 숲", "낮", "봄", "해", "나무", "숲", "느린 오후", "calm"]) {
    assert.equal(wallpaper(label).template, "calm");
    assert.equal(artwork(wallpaper(label)), day);
  }
  for (const label of ["숲의 밤", "달빛", "별이 뜬 하늘", "조용한 저녁", "작은 등불", "Moon over the lake"]) {
    assert.equal(wallpaper(label).template, "calm");
    assert.equal(artwork(wallpaper(label)), night);
  }
});

function checkSvg(svg, viewBox) {
  assert.ok(Buffer.byteLength(svg) < 40 * 1024);
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(svg.includes(`viewBox="${viewBox}"`));
  assert.ok(svg.endsWith("</svg>"));
  assert.equal(svg.indexOf("<svg", 1), -1);
  assert.equal(svg.indexOf("</svg>"), svg.length - 6);
  assert.doesNotMatch(svg, /<(?:script|text|image|foreignObject|style)\b|\b(?:href|src|on\w+)\s*=|url\(\s*[^#]/i);
}

test("all 52,728 TV template, palette and motif inputs produce bounded SVGs", () => {
  assert.deepEqual(Object.keys(TV_DEFAULTS), Object.keys(TV_SCENES));
  assert.deepEqual(Object.keys(PALETTES), lists.palette);
  assert.deepEqual(Object.keys(MOTIFS), lists.motif);
  for (const template of Object.keys(TV_SCENES)) {
    for (const palette of lists.palette) {
      for (const center of lists.motif) for (const side of lists.motif) for (const ambient of lists.motif) {
        const values = tvValues(template, { palette, motif: { center, side, ambient } });
        const expected = Object.fromEntries(Object.entries({ center, side, ambient }).map(([slot, motif]) => [
          slot, template === "cinema" && ["candles", "cake"].includes(motif) ? TV_DEFAULTS.cinema[slot] : motif,
        ]));
        assert.deepEqual(values, { template, palette, motifs: expected });
        checkSvg(renderTv(values), "0 0 1280 720");
      }
    }
  }
});

test("each TV composition keeps its own setting across every palette", () => {
  const settings = { kids_party: "kids-party-dome", party: "party-garlands", calm: "window-view", cinema: "cinema-screen" };
  for (const [template, setting] of Object.entries(settings)) {
    for (const palette of lists.palette) {
      const svg = renderTv(tvValues(template, { palette }));
      assert.ok(svg.includes(`id="${setting}"`));
      for (const other of Object.values(settings).filter(id => id !== setting)) assert.ok(!svg.includes(`id="${other}"`));
    }
  }
  assert.equal(tvValues("cinema").motifs.side, "popcorn");
});

test("all seven fridge motifs render text-free artwork for all six palettes", () => {
  for (const icon of FRIDGE_ICONS) {
    assert.ok(Object.values(itemTypes).some(type => type.icon === icon));
    assert.ok(lists.icon.includes(icon));
    for (const palette of lists.palette) {
      checkSvg(renderFridge(fridgeValues(icon, palette)), "0 0 360 420");
    }
  }
});

test("the presenter gallery shows the full palette grid, motif examples and fridge notices", () => {
  const [_, tv, variations, fridge] = previewGallery().split("<section ");
  assert.equal([...tv.matchAll(/<figure>/g)].length, 24);
  const defaults = tv.slice(0, tv.indexOf("<h3>다른 팔레트</h3>"));
  assert.equal([...defaults.matchAll(/<figure>/g)].length, 4);
  for (const template of Object.keys(TV_SCENES)) {
    assert.ok(defaults.includes(`<strong>${template}</strong><span>${TV_DEFAULTS[template].palette}</span>`));
    for (const palette of lists.palette) assert.ok(tv.includes(`<strong>${template}</strong><span>${palette}</span>`));
  }
  assert.equal([...variations.matchAll(/<strong>kids_party<\/strong>/g)].length, 4);
  assert.match(variations, /center <strong>crown<\/strong>/);
  assert.equal([...fridge.matchAll(/<canvas [^>]+data-notice="[^"]+"/g)].length, FRIDGE_ICONS.length);
  for (const icon of FRIDGE_ICONS) assert.ok(fridge.includes(`center <strong>${icon}</strong>`));
});

test("the artwork gallery keeps the plain fridge notice until corresponding artwork loads", () => {
  const frames = [];
  const images = [];
  let invalidations = 0;
  const panel = createFridgePanel((paint) => {
    const frame = { words: [], images: [] };
    frames.push(frame);
    paint({
      fillRect() {},
      fillText(text) { frame.words.push(text); },
      measureText(text) { return { width: text.length * 15 }; },
      createLinearGradient: () => ({ addColorStop() {} }),
      save() {}, restore() {},
      drawImage(image) { frame.images.push([image.src, this.globalAlpha]); },
    }, 360, 420);
  }, () => invalidations++, () => {
    const image = {};
    images.push(image);
    return image;
  });
  const current = () => frames.at(-1);
  const notice = "씻지 말고 키친타월을 깔아 냉장 보관하고, 토요일 꾸미기 직전에 씻어 주세요";
  const later = "생크림은 차갑게 두세요.";
  const firstArt = "data:image/svg+xml;base64,Zmlyc3Q=";
  const secondArt = "data:image/svg+xml;base64,c2Vjb25k";

  panel.show(notice);
  assert.equal(current().words.slice(1).join(""), notice);
  assert.deepEqual(current().images, []);
  assert.equal(images.length, 0);

  panel.show(notice, firstArt);
  assert.equal(current().words.slice(1).join(""), notice);
  assert.deepEqual(current().images, []);
  panel.show(later, secondArt);
  images[0].onload();
  assert.deepEqual(current().words, ["냉장고 안내", later]);
  assert.deepEqual(current().images, []);

  images[1].onload();
  assert.deepEqual(current().words, ["냉장고 안내", later]);
  assert.deepEqual(current().images, [[secondArt, .55]]);
  assert.equal(invalidations, 1);
  panel.show(later);
  assert.deepEqual(current().words, ["냉장고 안내", later]);
  assert.deepEqual(current().images, []);
});
