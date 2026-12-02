// Reasoning uses the Server's app contract. House surfaces use World observations.
import { createFlow } from "./flow.js";
import { buildChain } from "./chain.js";
import { readProblem } from "./wire.js";
import { stageScenes } from "./judgment.js";
import { replayFrames } from "./run.js";
import { worldFacts } from "./scene-rules.js";
import { createReasoning } from "./reasoning.js";
import { createPhone } from "./phone.js";
import { createEpisodeReader } from "./episode.js";
import { createHouseHistory } from "./house-replay.js";
import { createHouseTimeline } from "./house-timeline.js";
import { createPresenter } from "./presenter.js";
import { createRecordingPlayback } from "./recording.js";
import { createReplays, replayFromQuery } from "./replays.js";
import { createAppPhone, phoneHidden } from "./app-phone.js";
import { planPreviewMarkers } from "./plan-preview.js";

document.querySelector('meta[name="theme-color"]').content =
  getComputedStyle(document.documentElement).getPropertyValue("--paper").trim();

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const query = new URLSearchParams(location.search);
const RECORDING = query.get("recording");
const REPLAY = Boolean(RECORDING) || query.get("replay") === "1";
const QUIET_END = { event: "judgment.quiet_end" };
const OWNERS = { share: "앱 · 공유", card: "앱 · 카드", reasoning: "앱 · 판단 근거", home: "앱 · 우리 집", server: "서버 창" };

const defaultPath = (episode) => episode === "ep_9031" ? "house" : "plan";

const state = {
  config: null, scenes: null, flow: null, house: null, scale: 1, page: "reason",
  order: "birthday", draft: false, step: 0, mapOpen: false, sharing: false,
  runPath: null, draftPath: null, tags: [],
  episodeId: null, episode: null, rationale: null, rationaleMissing: false, judgment: [], cards: [], capture: null, reader: null,
  cardOpen: false, notifications: new Set(), dismissed: new Set(), started: new Set(),
  reactionPending: null, controlError: "", sharedEpisode: null, recordOpen: false, recordRequested: false, recordVisible: false, recordVisited: false,
  quietEnd: null, quietRamped: new Set(), clockMissing: false, clockMoments: false,
  readProblems: {}, cardsRead: false,
  auto: null, shownAt: null, homeId: "plan", followGuest: false, homeBusy: false, hub: null, snapshot: null, houseMarkup: "", chain: buildChain(),
  journal: null, pendingClockLines: new Set(), playedMotion: new Set(), appliedScene: null, replayStep: 0,
  // Server replay of a kept run (?replay_episode=&speed=); not the recording replay above.
  serverReplay: REPLAY ? null : replayFromQuery(query), kept: new Set(), keeping: false,
};

function retryNotice(error, reader) {
  if (state.reader !== reader || reader?.signal.aborted || !reader || readProblem(error.status)) return;
  state.retryUntil = performance.now() + 3500;
  ui.reasoning.renderStageIndicator();
}

async function observe(kind, path, options, { text = false, transform = (value) => value, read } = {}) {
  const { reader, record } = state;
  try {
    const response = await fetchResponse(path, options);
    const data = transform(await (text ? response.text() : response.json()));
    if (state.reader === reader) {
      const story = kind === "clock" ? Date.parse(data.now ?? data.story_at) : undefined;
      record?.(kind, data, ...ui.recording.stamp(story), read);
    }
    return data;
  } catch (error) {
    if (["episode", "rationale", "cards", "memory", "hub"].includes(kind)) retryNotice(error, reader);
    throw error;
  }
}

async function fetchResponse(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) throw Object.assign(new Error(response.status), { status: response.status });
  return response;
}

async function api(path, options) {
  return (await fetchResponse(path, options)).json();
}

function notice(text = "") {
  $("notice").textContent = text;
}

async function exchange(path, options) {
  const response = await fetch(path, options);
  const body = await response.json().catch(() => null);
  return { status: response.status, ok: response.ok, body };
}

// The scene clock measures audience dwell. It does not drive the Server.
const dwellParam = query.get("dwell");
const requestedDwell = dwellParam === null ? NaN : Number(dwellParam) * 1000;
const DWELL_MS = Number.isFinite(requestedDwell) ? Math.max(0, requestedDwell) : null;
const MANUAL = query.get("auto") === "0";

const PHONE_CLOCK = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function decorateHouseLabel(marker, { focused, moment }) {
  const label = marker.firstElementChild;
  const resting = !focused && !marker.hasAttribute("data-changed");
  marker.toggleAttribute("data-resting", resting);
  const value = label.querySelector(".device-value");
  value?.classList.toggle("visually-hidden", resting);
  if (value && marker.dataset.device === "fridge_01") value.title = value.textContent;

  let annotation = label.querySelector(".marker-moment");
  if (!annotation && moment && value) {
    annotation = document.createElement("span");
    annotation.className = "marker-moment";
    label.append(annotation);
  }
  if (annotation) {
    annotation.textContent = moment;
    annotation.hidden = !moment;
  }
}

async function refreshSnapshot() {
  const { reader } = state;
  const snapshot = await observe("snapshot", "/demo/api/sim/snapshot", { signal: AbortSignal.timeout(2500) });
  if (state.reader !== reader) return;
  state.snapshot = snapshot;
  ui.reasoning.refreshChain();
  if (state.page === "house") {
    ui.house.renderTimeline();
    void loadHouse();
  } else ui.phone.renderPhone();
  revealHouseState();
}

async function refreshHouseMarkers() {
  const { reader } = state;
  const markup = await observe("viewer", "/demo/api/sim/viewer", { signal: AbortSignal.timeout(2500) }, { text: true });
  if (state.reader === reader) {
    applyHouseMarkers(markup);
    if (state.page === "house") {
      ui.house.renderTimeline();
      void loadHouse();
    }
  }
}

const MARKER_TAGS = new Set(["SECTION", "DIV", "ARTICLE", "H2", "H3", "SPAN", "SMALL", "P", "BUTTON", "UL", "LI", "TIME"]);
const MARKER_ATTRIBUTE = /^(?:id|class|title|role|type|tabindex|datetime|popover|popovertarget|aria-[a-z-]+|data-[a-z-]+)$/;

async function checkHouseBeforeShare() {
  try {
    const response = await fetchResponse("/demo/api/sim/viewer", { cache: "no-store", signal: AbortSignal.timeout(2500) });
    const fragment = new DOMParser().parseFromString(await response.text(), "text/html");
    const markers = fragment.getElementById("viewer-markers");
    if (!markers) return;
    // These observations already exist before the order write, even if the next share rewinds story time.
    $("stale-house").hidden = !markers.querySelector("[data-signal], [data-guest-arrival], [data-device][data-changed]");
  } catch {
    // The share can still proceed if the viewer is temporarily unavailable.
  }
}

function checkHouseAtOpen(fragment, markers, facts) {
  const warning = $("stale-house");
  if (!warning.hidden) return;
  const sharedAt = Date.parse(state.episode?.shared_at);
  const worldAt = Date.parse(fragment.querySelector("time.wall-clock")?.getAttribute("datetime"));
  const guestAt = markers.querySelector("[data-guest-arrival]")?.dataset.guestArrival;
  const times = [...facts.map(({ at }) => Date.parse(at)), Date.parse(guestAt)];
  if (times.some((at) => at < sharedAt || at > worldAt)) warning.hidden = false;
}

function applyHouseMarkers(markup) {
  if (!markup || markup === state.houseMarkup) return;
  const fragment = new DOMParser().parseFromString(markup, "text/html");
  const markers = fragment.getElementById("viewer-markers");
  if (!markers || markers.tagName !== "DIV") return;
  const displayMarker = { epoch: markers.dataset.worldEpoch, revision: Number(markers.dataset.worldRevision) };
  if (displayMarker.epoch && displayMarker.epoch === state.displayMarker?.epoch &&
      displayMarker.revision < state.displayMarker.revision) return;
  for (const node of [markers, ...markers.querySelectorAll("*")]) {
    if (!MARKER_TAGS.has(node.tagName) || ["planned", "planned-clock", "planned-detail", "observed-outcome"].some((name) => node.classList.contains(name))) {
      node.remove();
      continue;
    }
    for (const attr of [...node.attributes]) {
      if (!MARKER_ATTRIBUTE.test(attr.name)) node.removeAttribute(attr.name);
    }
  }
  state.houseMarkup = markup;
  const facts = RECORDING ? [] : worldFacts(markers);
  if (!REPLAY && state.page === "house") checkHouseAtOpen(fragment, markers, facts);
  const clocks = [...markers.querySelectorAll("time.wall-clock")].map((node) => {
    const reading = { node, text: node.textContent, datetime: node.getAttribute("datetime") };
    node.textContent = "";
    node.removeAttribute("datetime");
    return reading;
  });
  const signature = markers.outerHTML;
  const current = getLiveMarkers();
  const unchanged = signature === state.markerSignature;
  const displayClocks = unchanged ? current.querySelectorAll("time.wall-clock") : clocks.map(({ node }) => node);
  clocks.forEach(({ text, datetime }, index) => {
    const node = displayClocks[index];
    if (node.textContent !== text) node.textContent = text;
    if (datetime === null) node.removeAttribute("datetime");
    else node.setAttribute("datetime", datetime);
  });
  if (unchanged) return;
  state.markerSignature = signature;
  state.displayMarker = displayMarker;
  state.displayReadings = new Map([...markers.querySelectorAll("[data-device][data-values]")].map(
    ({ dataset }) => [dataset.device, JSON.parse(dataset.values)]));
  if (liveMarkers) {
    liveMarkers = markers;
    return;
  }
  if (state.houseModule) state.houseModule.replaceHouseMarkers(current, markers);
  else current.replaceWith(markers);
  presentWorldMarkers(markers);
  revealHouseState();
}

let liveMarkers;

function getLiveMarkers() {
  return liveMarkers ?? $("viewer-markers");
}

function showReplayMarkers(markers) {
  const current = $("viewer-markers");
  if (!liveMarkers) {
    liveMarkers = current;
    state.personEndpoint = undefined;
    state.house.setPersonActionClient?.(null);
  }
  current.replaceWith(markers);
  state.house.setMarkers(markers);
}

function restoreLiveMarkers() {
  if (!liveMarkers) return;
  state.house.closeSelection();
  $("viewer-markers").replaceWith(liveMarkers);
  presentWorldMarkers(liveMarkers);
  liveMarkers = null;
}

function presentWorldMarkers(markers) {
  if (!state.house) return;
  const { personEndpoint, personShellOrigin } = markers.dataset;
  const endpoint = !RECORDING && personShellOrigin === location.origin ? personEndpoint : undefined;
  if (endpoint !== state.personEndpoint) {
    state.personEndpoint = endpoint;
    state.house.setPersonActionClient(endpoint ? state.houseModule.personActionClient(endpoint,
      () => api("/demo/api/sim/snapshot", { signal: AbortSignal.timeout(8000) })) : null);
  }
  state.house.setMarkers(markers);
}

function revealHouseState() {
  const ready = Boolean((state.serverReplay || state.snapshot) && state.houseMarkup && $("world").hasChildNodes());
  $("house-waiting").hidden = ready;
  $("view").toggleAttribute("data-observed", ready);
}

async function loadHouse() {
  if (state.houseLoading || $("world").hasChildNodes() || state.page !== "house" ||
      (!state.serverReplay && (!state.snapshot || !state.houseMarkup))) return;
  state.houseLoading = true;
  const base = state.serverReplay ? "/demo/plan-house/" : RECORDING ? "/demo/replay-house/" : "/sim/assets/house/";
  try {
    const [module, devices, scenes, vocabulary] = await Promise.all([
      import(base + "house.js"), import(base + "devices.js"), import(base + "scene.js"), import(base + "scene-vocabulary.js"),
    ]);
    state.validateScene = scenes.validateScene;
    state.sceneVocabulary = vocabulary.default;
    state.houseModule = module;
    state.houseDevices = devices.HOUSE_DEVICES;
    if (state.serverReplay && !state.houseMarkup) {
      const home = await api(base + "demo-home.json", { signal: AbortSignal.timeout(4000) });
      applyHouseMarkers(planPreviewMarkers(home.devices, devices.deviceFromMarker).outerHTML);
    }
  } catch {
    if (state.serverReplay) notice("집 미리보기를 불러오지 못했어요. 판단 화면에서 다시 열어 주세요.");
    return;
  } finally {
    state.houseLoading = false;
  }
  for (const name of ["house.css", "viewer.css"]) {
    const style = document.createElement("link");
    style.rel = "stylesheet";
    style.href = base + name;
    document.head.insertBefore(style, $("shell-style"));
  }
  try {
    // An empty sample map keeps the renderer's TV party atmosphere out of the shell.
    // All device readings still come from the Simulator's observed markers.
    state.house = state.houseModule.createHouse($("world"), {
      decorateLabel: decorateHouseLabel, sampleReadings: {}, timelineInsets: !REPLAY && !state.serverReplay,
    });
    presentWorldMarkers($("viewer-markers"));
  } catch (error) {
    const message = document.createElement("p");
    message.className = "error";
    message.textContent = "이 화면에서 입체 집을 열 수 없어요.";
    $("world").append(message);
    console.error(error);
  }
  ui.reasoning.refreshChain();
  ui.recording.flushReplayScenes();
  ui.house.renderTimeline();
  revealHouseState();
}

async function boot() {
  const [source, sceneData, itemTypes] = await Promise.all([
    api(RECORDING ? `/demo/api/recordings/${encodeURIComponent(RECORDING)}` : "/demo/api/config", {
      headers: query.has("episode") ? { "X-SPIRA-Demo-Episode": query.get("episode") } : {},
    }),
    api(new URL("./scenes.json", import.meta.url)),
    api(new URL("./item-types.json", import.meta.url)),
  ]);
  state.scenes = sceneData;
  state.itemTypes = itemTypes;
  state.config = RECORDING ? { household_id: source.household_id, story_timing: source.story_timing } : source;
  const stages = state.scenes.reason;
  state.scenes.reason = stages.flatMap(stageScenes);
  if (state.serverReplay && (!state.config.server || state.config.fixture)) state.serverReplay = null;
  $("frame").classList.toggle("server-replay", Boolean(state.serverReplay));
  $("phone-dock").hidden = phoneHidden(query, REPLAY || Boolean(state.serverReplay));
  ui.replays.bind();
  state.flow = createFlow($("stage-steps"), $("stage-beat"));
  ui.presenter.bindControls();

  $("frame").toggleAttribute("data-owners", query.get("owners") === "1");
  if (RECORDING) {
    state.episodeId = source.episode_id;
    state.replay = replayFrames(source.entries, state.scenes.house);
    state.runPath = source.demo_path ?? (state.replay.house.length ? "house" : "plan");
    state.tags = source.tags?.data ?? [];
    ui.recording.applyReplayFrame(state.replay.judgment);
    ui.reasoning.setStep(ui.reasoning.reasonStep("extract"));
    if (!state.episode) notice("이 녹화에는 받은 주문 결과가 없어요.");
    ui.reasoning.autoAdvance();
    ui.presenter.tickClock();
    return;
  }
  const id = state.serverReplay?.episode ?? query.get("episode");
  const requested = Number(query.get("step") || 0);
  const stage = Number.isInteger(requested) ? stages[Math.max(0, Math.min(stages.length - 1, requested))] : stages[0];
  const inHouse = id && (query.get("page") === "house" || requested === 6 || requested === 7);
  const step = ui.reasoning.reasonStep(inHouse ? "plan" : stage.id);
  state.houseLink = inHouse ? { record: requested === 7 } : null;
  state.cardOpen = Boolean(id && (inHouse || step >= ui.reasoning.reasonStep("plan")));
  if (id) ui.episode.readEpisode(id);
  ui.appPhone.mount();
  ui.appPhone.watch(id);
  ui.reasoning.setStep(step);
  if (id && !inHouse && (REPLAY || !query.has("step"))) ui.reasoning.autoAdvance();
  if (!state.config.server) notice("서버 연결 없음");
  if (!state.serverReplay) ui.house.pollHouse();
  ui.presenter.tickClock();
}

const context = {
  OWNERS, state, $, MANUAL, motion, sleep, REPLAY, RECORDING, DWELL_MS, PHONE_CLOCK, notice, exchange,
  defaultPath, api, QUIET_END, observe,
};
// Each viewer run owns its state and timers. Controllers call through this table after setup.
const ui = {
  surface: { revealHouseState, refreshSnapshot, refreshHouseMarkers, loadHouse, applyHouseMarkers, checkHouseBeforeShare,
    getLiveMarkers, showReplayMarkers, restoreLiveMarkers },
};
ui.reasoning = createReasoning(context, ui);
ui.phone = createPhone(context, ui);
ui.episode = createEpisodeReader(context, ui);
ui.house = createHouseTimeline(context, ui);
ui.houseHistory = createHouseHistory(context, ui);
ui.presenter = createPresenter(context, ui);
ui.recording = createRecordingPlayback(context, ui);
ui.replays = createReplays(context, ui);
ui.appPhone = createAppPhone(context, ui);

boot().catch((error) => {
  notice("시연 화면을 불러오지 못했어요.");
  console.error(error);
});
