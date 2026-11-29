import items from "./item-types.json" with { type: "json" };
import { FRIDGE_ICONS, fridgeValues, renderFridge } from "./fridge-artwork.js";

const FOOD_GLYPHS = { cake_mix: "▤", icing_pen: "╱", fish: "◫" };
const ILLUSTRATED = new Set(FRIDGE_ICONS.filter(icon => icon !== "generic"));
const ENDING = "(?:팩|병|통)?(?:에서|에게|으로|부터|까지|이며|이고|입니다|이에요|예요|[은는이가을를과와도만에의랑로])?";
const FOODS = Object.entries(items)
  .filter(([, { icon }]) => ILLUSTRATED.has(icon) || Object.hasOwn(FOOD_GLYPHS, icon))
  .map(([name, { icon }]) => ({
    name, icon,
    match: new RegExp(`(?<![가-힣])${name.replaceAll(" ", "\\s*")}${ENDING}(?![가-힣])`, "u"),
  }));

export function fridgeNoticeLabel(notice) {
  const storage = notice.normalize("NFKC").match(/냉장|냉동|상온|실온|차갑게/u)?.[0];
  switch (storage) {
    case "냉장":
    case "차갑게": return "냉장 보관";
    case "냉동": return "냉동 보관";
    case "상온":
    case "실온": return "실온 보관";
    default: return "보관 안내";
  }
}

export function fridgeNoticeIcon(notice) {
  const text = notice.normalize("NFKC");
  let first;
  for (const item of FOODS) {
    const index = text.search(item.match);
    if (index < 0) continue;
    if (!first || index < first.index || (index === first.index && item.name.length > first.name.length)) {
      first = { index, name: item.name, icon: item.icon };
    }
  }
  return first?.icon;
}

export function fridgeIconArt(icon) {
  if (ILLUSTRATED.has(icon)) {
    // Frame the existing food motif within a square for the door display.
    const svg = renderFridge(fridgeValues(icon)).replace(
      'width="360" height="420" viewBox="0 0 360 420"',
      'width="146" height="146" viewBox="107 229 146 146"',
    );
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
  }
}

export function fridgeIconGlyph(icon) {
  return FOOD_GLYPHS[icon];
}
