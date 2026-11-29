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
    const content = () => tv().filter(([kind]) => kind === "image" || kind === "text");
    const markers = (revision, values, sources) => view.markers({ [display]: values }, {
      dataset: { worldEpoch: "world", worldRevision: String(revision) },
      inventory: sources && { [display]: { wallpaperImages: JSON.stringify(sources) } },
    });

    markers(1, { ai_wallpaper: text });
    view.draw(0);
    const template = view.images.at(-1);
    view.load(template);
    assert.equal(content().at(-2)[1], template.src, "template is still visible");
    markers(1, { ai_wallpaper: text }, slides);
    const [first, second] = view.images.slice(-2);
    view.load(first);
    assert.equal(content().at(-2)[1], template.src, "template is still visible");
    view.load(second);
    assert.deepEqual(content().slice(-2), [["image", slides[0]], ["text", text]]);
    if (!reducedMotion) {
      view.draw(7500);
      assert.deepEqual(content().slice(-3), [["image", slides[0]], ["image", slides[1]], ["text", text]]);
    }
    view.draw(8100);
    assert.deepEqual(content().slice(-2), [["image", slides[reducedMotion ? 0 : 1]], ["text", text]]);
    markers(2, { power: false });
    assert.deepEqual(tv().at(-1), ["fill", "#000000"]);
  });
}
