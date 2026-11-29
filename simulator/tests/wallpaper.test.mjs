import assert from "node:assert/strict";
import test from "node:test";
import { houseHarness } from "./house-fixture.mjs";

const slides = ["/sim/assets/house/wallpaper-hash-0.png", "/sim/assets/house/wallpaper-hash-1.png"];

for (const reducedMotion of [false, true]) {
  test(`TV swaps the template for cached slides with reduced motion ${reducedMotion}`, t => {
    const view = houseHarness(t, { reducedMotion });
    const display = "display_01";
    const text = "달빛 아래 산";
    const tv = () => view.scene.getObjectByName("tv_screen").material.map.image.calls;
    const frame = () => {
      const calls = tv();
      return calls.slice(calls.findLastIndex(([kind, color]) => kind === "fill" && color === "#000000") + 1);
    };
    const markers = (revision, values, sources) => view.markers({ [display]: values }, {
      dataset: { worldEpoch: "world", worldRevision: String(revision) },
      inventory: sources && { [display]: { wallpaperImages: JSON.stringify(sources) } },
      captions: { [display]: `배경화면 · ${text}` },
    });

    markers(0, {});
    markers(1, { ai_wallpaper: text });
    view.draw(0);
    const template = view.images.at(-1);
    view.load(template);
    assert.deepEqual(frame().slice(-1), [["text", text]], "fallback keeps its title");
    markers(1, { ai_wallpaper: text }, slides);
    const [first, second] = view.images.slice(-2);
    view.load(first);
    assert.deepEqual(frame().filter(([kind]) => kind === "image"), [["image", template.src]]);
    view.load(second);
    assert.deepEqual(frame(), [["image", slides[0]]]);
    const [inset] = view.stage.children.find(node => node.className === "house-insets").children;
    assert.match(inset.children[0].children[0].textContent, /배경화면 · 달빛 아래 산/u);
    if (!reducedMotion) {
      view.draw(7500);
      assert.deepEqual(frame(), [["image", slides[0]], ["image", slides[1]]]);
    }
    view.draw(8100);
    assert.deepEqual(frame(), [["image", slides[reducedMotion ? 0 : 1]]]);
    markers(2, { power: false });
    assert.deepEqual(tv().at(-1), ["fill", "#000000"]);
  });
}
