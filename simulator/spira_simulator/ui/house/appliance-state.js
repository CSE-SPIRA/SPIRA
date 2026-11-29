const AIR_SPEED = { auto: .7, low: .45, mid: .9, high: 1.45 };
const PURIFIER_RING = { auto: "#79d8a8", sleep: "#789fe9", deodorize: "#d4a8ef", turbo: "#7bc7d8" };
const AIRCON_LED = { cool: "#5fb8ff", dry: "#c6afff", heat: "#ff9b54", auto: "#9be0b4", air_clean: "#65d4bb" };
const COURSE = { standard: "표준", wool_care: "울케어" };
const graphemes = new Intl.Segmenter("ko", { granularity: "grapheme" });

export function shortDisplayText(ctx, value, width) {
  const text = value.replace(/\s+/gu, " ").trim();
  if (ctx.measureText(text).width <= width) return text;
  if (ctx.measureText("…").width > width) return "";
  let prefix = "";
  for (const { segment } of graphemes.segment(text)) {
    if (ctx.measureText(prefix + segment + "…").width > width) break;
    prefix += segment;
  }
  return prefix.trimEnd() + "…";
}

export function running({ in_use, job_status }) {
  return in_use === true || job_status === "running";
}

export function displayWallpaper({ ai_wallpaper, power } = {}) {
  return power !== false && typeof ai_wallpaper === "string" ? ai_wallpaper : "";
}

export function speakerState({ play_music, percent, power, play }) {
  const playing = power !== false && Boolean(play_music || play?.playlist);
  const volume = percent ?? play?.volume ?? 40;
  return { playing, size: .97 + .7 * Math.min(100, Math.max(0, volume)) / 100 };
}

export function purifierState({ power, mode, level }) {
  const on = power !== false && Boolean(mode) && mode !== "off";
  return { ring: on ? PURIFIER_RING[mode] ?? PURIFIER_RING.auto : null,
    speed: on ? AIR_SPEED[level] ?? AIR_SPEED.auto : 0 };
}

export function airconState({ mode, target_temp, celsius, level, power_save }) {
  const led = AIRCON_LED[mode] ?? null;
  const temp = target_temp ?? celsius;
  return { led, text: led && Number.isFinite(temp) ? `${temp}°` : "",
    leaf: Boolean(led && power_save), speed: led ? AIR_SPEED[level] ?? AIR_SPEED.auto : 0 };
}

function timer(hours) {
  if (!Number.isFinite(hours)) return "";
  const minutes = Math.round(hours * 60);
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

export function courseState(type, values) {
  const { course_standby, course = course_standby?.course, menu, start_in_hours,
    finish_in_hours = course_standby?.finish_in_hours } = values;
  const name = type === "rice_cooker" ? menu : COURSE[course] ?? course;
  const time = timer(type === "dishwasher" ? start_in_hours : finish_in_hours);
  return { text: name ? [name, time].filter(Boolean).join(" · ") : "",
    running: running(values) };
}
