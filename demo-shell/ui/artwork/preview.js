import { createFridgePanel } from "./fridge.js";
import { previewGallery } from "./gallery.js";

const gallery = document.getElementById("artwork-gallery");
gallery.innerHTML = previewGallery();

await Promise.allSettled([
  document.fonts.load('500 36px "IBM Plex Sans KR"'),
  document.fonts.load('600 34px "IBM Plex Sans KR"'),
]);
for (const canvas of gallery.querySelectorAll("canvas")) {
  const ctx = canvas.getContext("2d");
  const panel = createFridgePanel(draw => draw(ctx, canvas.width, canvas.height), () => {});
  panel.show(canvas.dataset.notice, canvas.dataset.art);
}
