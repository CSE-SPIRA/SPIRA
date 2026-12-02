import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { fixture, sceneFixture } from "./scene-fixture.mjs";
import { fridgeValues } from "../ui/artwork/fridge.js";
import { withSceneArtwork } from "../ui/artwork/scene.js";
import { tvValues } from "../ui/artwork/tv.js";

const house = new URL("../../simulator/spira_simulator/ui/house/", import.meta.url);
// Resolve the Simulator's public URLs to their source files for the Node test.
registerHooks({
  resolve(specifier, context, nextResolve) {
    const prefixes = ["/sim/assets/house/", "/demo/replay-house/"];
    if (specifier === "/demo/shared/vocabulary.js") specifier = prefixes[0] + "vocabulary.js";
    const prefix = prefixes.find((value) => specifier.startsWith(value));
    if (prefix) {
      const asset = specifier.slice(prefix.length);
      specifier = asset === "house.js" && globalThis.sceneRenderer
        ? "data:text/javascript,export const createHouse = (...args) => globalThis.sceneRenderer(...args); export const replaceHouseMarkers = (old, next) => old.replaceWith(next)"
        : new URL(asset, house).href;
    }
    return nextResolve(specifier, context);
  },
});
const { buildChain: makeChain, houseDevicePresentation } = await import("../ui/chain.js");
const { HOUSE_DEVICES } = await import(new URL("devices.js", house));
const buildChain = (options) => makeChain({ houseDevices: HOUSE_DEVICES, ...options });
const { HOUSE_ROOM_VIEWS, layoutHouseLabels, orientHouseCamera, projectHouseLabels } = await import(new URL("house.js", house));
const { OrthographicCamera, Vector3 } = await import(new URL("vendor/three.module.min.js", house));

const shellScenes = JSON.parse(readFileSync(
  new URL("../ui/scenes.json", import.meta.url)));
const { house: wording } = shellScenes;
const { buildMoments } = await import("../ui/scene-rules.js");
const { buildPresenterCues } = await import("../ui/presenter-cues.js");
const itemTypes = JSON.parse(readFileSync(new URL("../ui/item-types.json", import.meta.url)));
const shellHtml = readFileSync(new URL("../ui/index.html", import.meta.url), "utf8");
const shellCss = readFileSync(new URL("../ui/demo.css", import.meta.url), "utf8");

function birthday() {
  const episode = fixture("ep_9031", "episode");
  const rationale = fixture("ep_9031", "rationale");
  const card = fixture("ep_9031", "card.v1");
  const hubPlan = fixture("ep_9031", "plan.v1");
  return { episode, rationale, card, hubPlan };
}

function receipt(episode, at = episode.shared_at) {
  return { kind: "plan", plan_id: episode.episode_id, at };
}

function stubJournal() {
  const rows = new Map();
  return (path, facts, observations = []) => {
    if (!path.startsWith("/demo/api/sim/journal?")) return;
    for (const fact of [...facts, ...observations]) {
      const key = JSON.stringify([fact.event, fact.at, fact.device, fact.operation, fact.values]);
      if (!rows.has(key)) rows.set(key, { ...fact, sequence: rows.size + 1 });
    }
    const after = Number(new URL("http://test" + path).searchParams.get("after"));
    return Response.json({ world_epoch: "test", world_revision: rows.size,
      changes: [...rows.values()].filter(row => row.sequence > after) });
  };
}

let shellRun = 0;

async function openShell(t, query, reply, withHouse = false, { applyScene, onFridgeNoticeItems } = {}) {
  const elements = new Map();
  const element = () => {
    const attributes = new Map();
    const classes = new Set();
    return {
      ownerDocument: globalThis.document,
      dataset: {}, style: new Map(),
      classList: {
        toggle(name, force) { if (force) classes.add(name); else classes.delete(name); },
        contains(name) { return classes.has(name); },
      },
      children: [], append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      addEventListener(type, listener) { this[`on${type}`] = listener; },
      setAttribute(name, value) { attributes.set(name, value); },
      getAttribute(name) { return attributes.get(name); },
      removeAttribute(name) { attributes.delete(name); },
      toggleAttribute(name, force) { if (force) attributes.set(name, ""); else attributes.delete(name); },
      contains() { return false; }, querySelector() { return null; },
      replaceWith(node) { elements.set("viewer-markers", node); },
      hasChildNodes() { return true; }, querySelectorAll() { return []; }, focus() {},
    };
  };
  const byId = (id) => {
    if (!elements.has(id)) {
      const node = element();
      node.style.setProperty = node.style.set;
      node.hidden = new RegExp(`id="${id}"[^>]*\\bhidden\\b`).test(shellHtml);
      elements.set(id, node);
    }
    return elements.get(id);
  };
  const pageButtons = ["reason", "house"].map((page) => Object.assign(element(), { dataset: { page } }));
  const worldMarkers = [];
  const selectionCloses = [];
  const drawn = [];
  if (withHouse) byId("world").hasChildNodes = () => byId("world").children.length > 0;
  const frameDimensions = Object.fromEntries([...shellCss.matchAll(/--stage-(width|height): (\d+)px/g)]
    .map(([, key, value]) => [key, Number(value)]));
  let resize;
  const timers = [];
  const recordings = new Map();
  const recordingPaths = new Map();
  const confirmations = [];
  const navigations = [];
  let now = 0;
  let timerId = 0;
  const globals = {
    sceneRenderer: withHouse ? (stage) => {
      stage.append({});
      return {
        resize() {}, closeSelection() { selectionCloses.push(true); },
        setMarkers(markers) { worldMarkers.push(markers); }, setPresentation() {}, clearScene() {},
        setFridgeNoticeItems: onFridgeNoticeItems,
        setScene(scene) {
          applyScene?.(scene);
          drawn.push(scene);
          return { ok: true };
        },
      };
    } : undefined,
    document: {
      head: { insertBefore() {} },
      getElementById: byId, querySelector: element,
      createElement(tag) {
        if (tag !== "canvas") return element();
        const drawn = [];
        return {
          getContext: () => ({ fillRect() {}, fillText(text) { drawn.push(text); } }),
          toDataURL: () => "data:image/png;base64,",
          toBlob: (callback) => callback(new Blob(drawn, { type: "image/png" })),
        };
      },
      querySelectorAll: (selector) => ({
        "[data-page]": pageButtons,
      }[selector] ?? []),
      addEventListener(type, listener) { this[`on${type}`] = listener; },
    },
    window: {
      addEventListener(event, handler) { if (event === "resize") resize = handler; },
      confirm(message) { confirmations.push(message); return true; },
    },
    location: { search: query, replace(url) { navigations.push(url); } },
    CSS: { supports: () => false },
    DOMParser: class {
      parseFromString(markup) {
        const start = markup.indexOf('<div id="viewer-markers"');
        const markerMarkup = markup.slice(start);
        const clockTag = /<time class="wall-clock" datetime="([^"]+)">([^<]*)<\/time>/g;
        const clocks = [...markerMarkup.matchAll(clockTag)].map(([, datetime, textContent]) => {
          const clock = Object.assign(element(), { textContent });
          clock.setAttribute("datetime", datetime);
          return clock;
        });
        const marker = Object.assign(element(), { id: "fridge-marker" });
        const guestArrival = /data-guest-arrival="([^"]+)"/.exec(markerMarkup)?.[1];
        const root = Object.assign(element(), {
          tagName: "DIV", attributes: [], markup,
          dataset: {
            worldEpoch: /data-world-epoch="([^"]+)"/.exec(markerMarkup)?.[1],
            worldRevision: /data-world-revision="([^"]+)"/.exec(markerMarkup)?.[1],
          },
          querySelector(selector) {
            if (selector === "#fridge-marker" && markerMarkup.includes(marker.id)) return marker;
            if (selector === "[data-guest-arrival]" && guestArrival) return { dataset: { guestArrival } };
            if (selector === "[data-signal], [data-guest-arrival], [data-device][data-changed]" &&
                (guestArrival || /data-(signal|changed)=/.test(markerMarkup))) return {};
            return null;
          },
          querySelectorAll(selector) {
            if (selector === "time.wall-clock") return clocks;
            if (selector === "[data-signal]") {
              return [...markup.matchAll(/data-signal="([^"]+)"><time datetime="([^"]+)"/g)]
                .map(([, signal, at]) => ({ dataset: { signal }, querySelector: () => ({ getAttribute: () => at }) }));
            }
            if (selector === "[data-device][data-person-at]") {
              return [...markup.matchAll(/data-device="([^"]+)" data-person-at="([^"]+)"/g)]
                .map(([, device, personAt]) => ({ dataset: { device, personAt } }));
            }
            if (selector === "[data-device][data-values]") {
              return [...markup.matchAll(/data-device="([^"]+)" data-values='([^']+)'/g)]
                .map(([, device, values]) => ({ dataset: { device, values } }));
            }
            return [];
          },
        });
        Object.defineProperty(root, "outerHTML", {
          get() {
            let index = 0;
            return markerMarkup.replace(clockTag, () => {
              const clock = clocks[index++];
              return JSON.stringify([clock.getAttribute("datetime"), clock.textContent]);
            });
          },
        });
        const wallClock = [...markup.slice(0, start).matchAll(clockTag)][0];
        return {
          getElementById: () => start < 0 ? null : root,
          querySelector: (selector) => selector === "time.wall-clock" && wallClock
            ? { getAttribute: () => wallClock[1] } : null,
        };
      }
    },
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    matchMedia: () => ({ matches: true }), requestAnimationFrame() {},
    innerWidth: 1920, innerHeight: 1080,
  };
  for (const [key, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key]);
  }
  t.mock.method(performance, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (callback, ms) => {
    const id = ++timerId;
    timers.push({ id, callback, ms, at: now + ms });
    return id;
  });
  t.mock.method(globalThis, "clearTimeout", (id) => {
    const index = timers.findIndex((timer) => timer.id === id);
    if (index >= 0) timers.splice(index, 1);
  });
  t.mock.method(globalThis, "fetch", async (input, options) => {
    if (input instanceof URL && input.pathname.endsWith("/scenes.json")) return Response.json(shellScenes);
    if (input instanceof URL && input.pathname.endsWith("/item-types.json")) return Response.json(itemTypes);
    if (options?.method === "POST" && input.startsWith("/demo/api/recordings/")) {
      const batch = JSON.parse(options.body);
      const entries = recordings.get(input) ?? [];
      assert.equal(batch.offset, entries.length);
      entries.push(...batch.entries);
      recordings.set(input, entries);
      recordingPaths.set(input, batch.demo_path);
      return Response.json({ offset: entries.length });
    }
    return reply(input, options);
  });
  Object.assign(byId("frame"), { offsetWidth: frameDimensions.width, offsetHeight: frameDimensions.height });
  await import(`../ui/demo.js?test=${++shellRun}`);
  await settle();
  return {
    byId, pageButtons, worldMarkers, selectionCloses, recordings, recordingPaths, drawn, confirmations, navigations,
    pressKey(key) {
      const event = { key, target: { closest: () => null }, preventDefault() { this.handled = true; } };
      document.onkeydown(event);
      assert.equal(event.handled, true);
    },
    resize(width, height) {
      Object.defineProperty(globalThis, "innerWidth", { configurable: true, value: width });
      Object.defineProperty(globalThis, "innerHeight", { configurable: true, value: height });
      resize();
      return byId("frame").style.get("--scale");
    },
    async runTimer(ms) {
      const index = timers.findIndex((timer) => timer.ms === ms);
      assert.notEqual(index, -1, `expected a ${ms}ms timer`);
      const [timer] = timers.splice(index, 1);
      now = Math.max(now, timer.at);
      timer.callback();
      await settle();
    },
    // Runs pending timers in time order until the clock has moved by `ms` (polls, dwells, waits together).
    async runFor(ms) {
      const until = now + ms;
      while (timers.length) {
        timers.sort((a, b) => a.at - b.at);
        if (timers[0].at > until) break;
        const [timer] = timers.splice(0, 1);
        now = Math.max(now, timer.at);
        timer.callback();
        await settle();
      }
      now = Math.max(now, until);
    },
  };
}

test("clock-only viewer changes keep the marker tree and focused fridge node", async (t) => {
  let second = 0;
  const { episode, rationale, card, hub } = sceneFixture();
  const shell = await openShell(t, "?episode=ep_9031&page=house", (path) => {
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json(hub);
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith("/ep_9031")) return Response.json(episode);
    if (path === "/demo/api/sim/viewer") return new Response(
      `<time class="wall-clock" datetime="2026-10-17T10:00:0${second}.123456+09:00">10:00</time>
      <div id="viewer-markers"><article id="fridge-marker"></article>
      <time class="wall-clock" datetime="2026-10-17T10:00:0${second}.123456+09:00">10:00:0${second}</time></div>`);
    return new Response(null, { status: 404 });
  });
  const markers = shell.byId("viewer-markers");
  const fridge = markers.querySelector("#fridge-marker");
  document.activeElement = fridge;
  const [clock] = markers.querySelectorAll("time.wall-clock");
  second++;
  await shell.runTimer(800);
  assert.ok(fridge);
  assert.equal(shell.byId("viewer-markers"), markers);
  assert.equal(markers.querySelector("#fridge-marker"), fridge);
  assert.equal(document.activeElement, fridge);
  assert.equal(clock.textContent, "10:00:01");
  assert.equal(clock.getAttribute("datetime"), "2026-10-17T10:00:01.123456+09:00");
});

test("a second share warns before sending when the World still shows guests", async (t) => {
  const { episode, facts, viewer } = sceneFixture();
  const guests = facts.find(({ event }) => event === "guest_arrived");
  assert.ok(Date.parse(guests.at) > Date.parse(episode.shared_at));
  let existing = [];
  let shares = 0;
  const checks = [];
  const shell = await openShell(t, "?auto=0", (path, options) => {
    if (path === "/demo/api/config") return Response.json({ server: true, fixture: true, household_id: "h_042" });
    if (path === "/demo/api/sim/viewer") {
      assert.equal(options.cache, "no-store");
      return new Response(viewer(existing));
    }
    if (path === "/demo/api/order") {
      checks.push(shell.byId("stale-house").hidden);
      shares++;
      return Response.json({ episode_id: shares === 1 ? episode.episode_id : episode.episode_id + "2" });
    }
    return new Response(null, { status: 404 });
  });
  assert.equal(shell.byId("stale-house").hidden, true);
  await shell.byId("next-cue").onclick();
  await settle();
  existing = [guests];
  shell.byId("orders").onclick({ target: { closest: () => ({ dataset: { order: "birthday" } }) } });
  assert.equal(shell.byId("next-cue").textContent, "다음: 공유");
  await shell.byId("next-cue").onclick();
  await settle();
  assert.deepEqual(checks, [true, false]);
  assert.equal(shell.byId("stale-house").hidden, false);
  assert.match(shellHtml, /이전 시연의 집 상태가 남아 있어요\./);
  assert.match(shellHtml, /id="reset-notice"[^>]*>새로 시작<\/button>/);
  assert.match(shellHtml, /터미널에서는 Ctrl-C 후 <code>server\/scripts\/demo_live\.sh --fresh<\/code>를 실행하세요\./);
  assert.equal((shellHtml.match(/id="stale-house"/g) ?? []).length, 1);
});

for (const control of ["reset-top", "reset-notice"]) {
  test(`${control} confirms, saves the reset entry, and returns to stage 1 after readiness`, async (t) => {
    const { episode, facts, viewer } = sceneFixture();
    const guests = facts.filter(({ event }) => event === "guest_arrived");
    const reset = Promise.withResolvers();
    const requests = [];
    const shell = await openShell(t, "?auto=0", (path, options) => {
      if (path === "/demo/api/config") return Response.json({ server: true, fixture: true, reset: true, household_id: "h_042" });
      if (path === "/demo/api/sim/viewer") return new Response(viewer(guests));
      if (path === "/demo/api/order") return Response.json({ episode_id: episode.episode_id });
      if (path === "/demo/api/reset") {
        requests.push(options.method);
        const [entries] = shell.recordings.values();
        assert.deepEqual(entries.slice(-2).map(({ kind, data }) => [kind, data]), [
          ["presenter", { action: "reset" }], ["finish", { stage: "reset" }],
        ]);
        return reset.promise;
      }
      return new Response(null, { status: 404 });
    });
    await shell.byId("next-cue").onclick();
    assert.equal(shell.byId("stale-house").hidden, false);
    assert.equal(shell.byId(control).hidden, false);
    await shell.byId(control).onclick();
    assert.equal(shell.byId("reset-status").textContent, "집과 판단 기록을 처음 상태로 돌려요. 녹화는 남아요. 한 번 더 누르면 시작해요.");
    assert.equal(shell.byId(control).textContent, "한 번 더 눌러 새로 시작");
    assert.deepEqual(requests, []);
    assert.deepEqual(shell.confirmations, []);
    const pending = shell.byId(control).onclick();
    await settle();
    assert.match(shell.byId("reset-status").textContent, /돌리는 중/);
    assert.equal(shell.byId(control).textContent, "새로 시작");
    assert.equal(shell.byId("reset-top").disabled, true);
    assert.equal(shell.byId("reset-notice").disabled, true);
    await shell.byId(control).onclick();
    assert.deepEqual(requests, ["POST"]);
    assert.deepEqual(shell.navigations, []);
    reset.resolve(new Response(null, { status: 204 }));
    await pending;
    assert.deepEqual(shell.navigations, ["/demo"]);
  });
}

test("a failed reset shows the local scope and leaves the current page available", async (t) => {
  const requests = [];
  const shell = await openShell(t, "?auto=0", (path, options) => {
    if (path === "/demo/api/config") return Response.json({ server: true, reset: true });
    if (path === "/demo/api/reset") {
      requests.push(options.method);
      return new Response(null, { status: 503 });
    }
    return new Response(null, { status: 404 });
  });
  assert.doesNotMatch(shellHtml, /id="reset-drawer"/);
  assert.doesNotMatch(shellHtml, /id="house-replay"|집 다시 보기/);
  await shell.byId("reset-top").onclick();
  assert.match(shell.byId("reset-status").textContent, /서버의 주문과 판단 기록, 녹화는 남아요\. 한 번 더 누르면 시작해요\./);
  assert.deepEqual(requests, []);
  await shell.byId("reset-top").onclick();
  assert.deepEqual(requests, ["POST"]);
  assert.match(shell.byId("reset-status").textContent, /새로 시작하지 못했어요/);
  assert.deepEqual(shell.navigations, []);
  assert.equal(shell.byId("reset-top").disabled, false);
  assert.equal(shell.byId("phone-dock").inert, false);
});

test("opening the house detects guest presence from before a story-clock rewind", async (t) => {
  const { episode, rationale, card, hub, facts, viewer } = sceneFixture();
  const guests = facts.find(({ event }) => event === "guest_arrived");
  const now = hub.ledger[0].at;
  assert.ok(Date.parse(guests.at) > Date.parse(now));
  assert.ok(Date.parse(now) >= Date.parse(episode.shared_at));
  const shell = await openShell(t, "?episode=ep_9031&page=house", (path) => {
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json(hub);
    if (path === "/demo/api/sim/viewer") return new Response(
      `<time class="wall-clock" datetime="${now}"></time>${viewer([guests])}`);
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith("/ep_9031")) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  assert.equal(shell.byId("home").hidden, false);
  assert.equal(shell.byId("stale-house").hidden, false);
});

test("the stage strip marks each stage done only when its own result arrives", async (t) => {
  const { episode, rationale, card, hubPlan } = birthday();
  const id = episode.episode_id;
  const detail = { ...episode, status: "reading", items: [], item_tasks: [], card_ids: [] };
  let rationaleResult;
  let cards = [];
  let ledger = [];
  const shell = await openShell(t, `?episode=${id}&step=1&auto=0`, (path) => {
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json({ ledger });
    if (path.endsWith("/rationale")) return rationaleResult ? Response.json(rationaleResult) : new Response(null, { status: 404 });
    if (path.includes("/cards")) return Response.json({ cards });
    if (path.endsWith(id)) return Response.json(detail);
    return new Response(null, { status: 404 });
  });
  const strip = shell.byId("stage-steps").children;
  const done = () => strip.filter((node) => node.classList.contains("done")).map((node) => node.dataset.stage);
  const current = () => strip.find((node) => node.getAttribute("aria-current") === "step")?.dataset.stage;
  assert.deepEqual(strip.map(({ textContent }) => textContent), ["주문 추출", "맥락 검색", "의도 추론", "할 일 생성", "계획 확정", "집 실행", "기억 저장"]);
  assert.equal(current(), "extract");
  assert.deepEqual(done(), []);

  detail.items = episode.items;
  await shell.runTimer(1000);
  assert.deepEqual(done(), ["extract"]);
  rationaleResult = { ...rationale, intents: [], tasks: [], item_tasks: [] };
  await shell.runTimer(1000);
  assert.deepEqual(done(), ["extract", "context"]);
  rationaleResult.intents = rationale.intents;
  await shell.runTimer(1000);
  assert.deepEqual(done(), ["extract", "context", "intent"]);
  rationaleResult.tasks = rationale.tasks;
  await shell.runTimer(1000);
  assert.deepEqual(done(), ["extract", "context", "intent", "tasks"]);
  cards = [card];
  await shell.runTimer(1000);
  assert.deepEqual(done(), ["extract", "context", "intent", "tasks", "plan"]);
  assert.equal(current(), "extract");

  ledger = [{ kind: "plan", plan_id: "ep_other", at: hubPlan.sent_at }];
  await shell.runTimer(800);
  assert.equal(strip[5].classList.contains("done"), false);
  ledger.push({ kind: "plan", plan_id: id, at: hubPlan.sent_at });
  await shell.runTimer(800);
  assert.equal(strip[5].classList.contains("done"), true);
  assert.equal(current(), "extract");
});

test("the phone and presenter toggle switch the same right area in place", async (t) => {
  const { episode, rationale, card, hubPlan } = birthday();
  card.notify = false;
  let receiptAt = new Date(Date.parse(episode.shared_at) - 1000).toISOString();
  const shell = await openShell(t, `?episode=${episode.episode_id}&step=5`, (path) => {
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json({ ledger: [receipt(episode, receiptAt)] });
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith(episode.episode_id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  assert.match(shellHtml, /id="phone-dock"[\s\S]*<\/aside>\s*<div id="right-area">[\s\S]*id="stage-steps"[\s\S]*id="reason"[\s\S]*id="home"[\s\S]*<\/section>\s*<\/div>\s*<\/main>/);
  assert.equal((shellHtml.match(/id="phone-dock"/g) ?? []).length, 1);
  const current = () => shell.byId("stage-steps").children.find((node) => node.getAttribute("aria-current") === "step");
  const view = () => [shell.byId("reason").hidden, shell.byId("home").hidden, current().dataset.stage];
  assert.deepEqual(view(), [false, true, "plan"]);
  assert.equal(shell.byId("phone-map").disabled, true);
  assert.equal(shell.pageButtons[1].disabled, true);
  assert.equal(shell.byId("stage-steps").children[5].classList.contains("done"), false);
  shell.byId("phone-map").onclick();
  shell.pageButtons[1].onclick();
  assert.deepEqual(view(), [false, true, "plan"]);
  receiptAt = hubPlan.sent_at;
  await shell.runTimer(800);
  assert.equal(shell.byId("phone-map").getAttribute("data-expected"), "");
  shell.byId("phone-map").onclick();
  assert.deepEqual(view(), [true, false, "hub"]);
  assert.equal(current().classList.contains("done"), true);
  assert.equal(shell.byId("arch").hidden, true);   // the house has no architecture strip
  assert.equal(shell.byId("phone-map").getAttribute("aria-pressed"), "true");
  assert.match(shell.byId("phone-content").innerHTML, /우리 집/);
  const [judgment, house] = shell.pageButtons;
  judgment.onclick();
  assert.deepEqual(view(), [false, true, "plan"]);
  house.onclick();
  assert.deepEqual(view(), [true, false, "hub"]);
  const steps = shell.byId("stage-steps");
  steps.onclick({ target: { closest: () => steps.children[4] } });
  assert.deepEqual(view(), [false, true, "plan"]);
  assert.match(shellHtml, /data-page="reason" aria-pressed="true">계획<\/button>/);
});

test("the desktop frame fits the two projector viewports without changing the stage layout", async (t) => {
  const shell = await openShell(t, "?auto=0", (path) => {
    if (path === "/demo/api/config") return Response.json({ server: false });
    return new Response(null, { status: 404 });
  });
  assert.equal(shell.resize(1920, 1080), 1);
  assert.equal(shell.resize(1440, 900), 0.75);
  assert.match(shellCss, /body\{overflow:hidden/);
  assert.doesNotMatch(shellCss.match(/#stage-copy\{[^}]+\}/)[0], /overflow/);
});

test("the phone highlights sharing and the presenter helper explains why it waits", async (t) => {
  const shares = [];
  const detail = Promise.withResolvers();
  const episode = fixture("ep_9150", "episode");
  const rationale = fixture("ep_9150", "rationale");
  const shell = await openShell(t, "?auto=0", (path, options) => {
    if (path === "/demo/api/config") return Response.json({ server: true, fixture: true, household_id: "h_042" });
    if (path === "/demo/api/order") {
      shares.push(options.body);
      return Response.json({ episode_id: episode.episode_id, status: "received" });
    }
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.endsWith("/cards")) return Response.json({ cards: [] });
    if (path.endsWith(episode.episode_id)) return detail.promise;
    return new Response(null, { status: 404 });
  });
  assert.equal(shell.byId("next").disabled, true);
  assert.equal(shell.byId("orders").hidden, false);
  assert.equal(shell.byId("next-share").hidden, false);
  assert.match(shell.byId("phone-content").innerHTML, /id="sample" data-expected/);
  assert.match(shellHtml, /먼저 주문을 공유해 주세요/);
  shell.byId("next").onclick();
  await settle();
  assert.equal(shares.length, 0);
  shell.byId("orders").onclick({ target: { closest: () => ({ dataset: { order: "groceries" } }) } });
  await shell.byId("sample").onclick();
  await settle();
  assert.equal(shares.length, 1);
  assert.equal(shares[0].get("sample"), "groceries");
  assert.match(await shares[0].get("images").text(), /우유 1L/);
  assert.equal(shell.byId("next-share").hidden, true);
  assert.match(shell.byId("phone-content").innerHTML, /주문을 보냈어요/);
  detail.resolve(Response.json(episode));
  await settle();
  assert.equal(shell.byId("next").disabled, false);
  assert.match(shell.byId("phone-content").innerHTML, /주문을 읽었어요/);
});

test("a real Server run shows missing stages and uses its own card and Hub receipt", async (t) => {
  const id = "ep_123";
  const household = "h_123";
  const base = birthday().card;
  const liveCard = { ...base, episode_id: id, card_id: "nc_123",
    lines: [{ ...base.lines[0], text: "서버가 보낸 준비" }] };
  const ledger = [{ kind: "plan", plan_id: id, plan_version: 1, at: liveCard.updated_at }];
  const writes = [];
  const journal = stubJournal();
  const shell = await openShell(t, "?auto=0", (path, options) => {
    if (options?.method === "POST") writes.push(path);
    if (path.startsWith("/demo/api/sim/journal?")) return journal(path, [{ event: "event_end", at: liveCard.updated_at }], []);
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: household });
    if (path === "/demo/api/hub") return Response.json({ ledger });
    if (path === "/demo/api/sim/viewer") {
      return new Response(`<div id="viewer-markers"><div data-signal="empty"><time datetime="${liveCard.updated_at}"></time></div></div>`);
    }
    if (path === "/demo/api/order") {
      assert.deepEqual([...options.body.keys()], ["images"]);
      return Response.json({ episode_id: id, status: "received" }, { status: 202 });
    }
    if (path.startsWith(`/demo/api/server/v1/households/${household}/cards`)) return Response.json({ cards: [liveCard] });
    return new Response(null, { status: 404 });
  });
  assert.equal(shell.byId("orders").hidden, true);
  assert.doesNotMatch(shell.byId("phone-content").innerHTML, /예시 주문|scan-picture/);
  shell.byId("files").onchange({ target: { files: [new File(["real order"], "order.png", { type: "image/png" })] } });
  await settle();

  for (const stage of ["extract", "context", "intent", "tasks"]) {
    shell.byId("next").onclick();
    assert.equal(shell.byId("reason-layout").dataset.stage, stage);
    assert.match(shell.byId("stage-copy").innerHTML, /서버가 아직 이 단계를 내보내지 않아요/);
    assert.doesNotMatch(shell.byId("stage-beat").textContent, /기다려요/);
  }
  shell.byId("card-notification").onclick();
  await shell.runTimer(800);
  assert.equal(shell.byId("reason-layout").dataset.stage, "plan");
  assert.match(shell.byId("stage-copy").innerHTML, /서버가 보낸 준비/);
  assert.equal(shell.byId("phone-map").disabled, false);
  shell.byId("phone-map").onclick();
  assert.equal(shell.byId("home").hidden, false);
  assert.equal(shell.byId("presenter-clock").hidden, true);
  assert.equal(shell.byId("clock-unavailable").hidden, false);
  shell.byId("presenter-controls").onclick({ target: { closest: () => ({ dataset: { presenter: "clock" } }) } });
  await settle();
  assert.deepEqual(writes, ["/demo/api/order"]);
  shell.byId("next").onclick();
  shell.byId("next").onclick();
  await settle();
  assert.equal(shell.byId("record-results").hidden, false);
  assert.match(shell.byId("record-results").innerHTML, /서버가 아직 이 단계를 내보내지 않아요/);
});

test("live judgment dwells on each ready stage and waits for a notification tap", async (t) => {
  const { episode, rationale, card } = birthday();
  episode.status = "notified";
  const { episode_id: id } = episode;
  const plan = { kind: "plan", plan_id: id, plan_version: 1, previous_version: null, at: card.updated_at,
    reports: [{ kind: "ack", delivered: true }], ack: { status: "admitted", rejected_tasks: [] } };
  let upload;
  const shell = await openShell(t, "", (path, options) => {
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/order") {
      upload = options.body;
      return Response.json({ episode_id: id, status: "received" }, { status: 202 });
    }
    if (path === "/demo/api/hub") return Response.json({ ledger: [plan] });
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith(id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  shell.byId("files").onchange({ target: { files: [new File(["order image"], "order.png", { type: "image/png" })] } });
  await settle();
  assert.equal(shell.byId("next").disabled, false, shell.byId("notice").textContent);
  assert.deepEqual([...upload.keys()], ["images"]);
  const stage = () => shell.byId("reason-layout").dataset.stage;
  assert.equal(stage(), "share");
  assert.equal(shell.byId("orders").hidden, true);
  assert.equal(shell.byId("phone-map").disabled, true);
  assert.doesNotMatch(shell.byId("phone-content").innerHTML, /준비 카드 알림/);
  const beat = () => shell.byId("stage-beat").textContent;
  const pane = (id) => shell.byId(`judgment-${id}`);
  await shell.runTimer(5000);
  assert.equal(stage(), "extract");
  assert.match(beat(), /물건 9종 읽음/);
  assert.doesNotMatch(beat(), /평소|일정|의도/);
  assert.equal(pane("calendar").hidden, true);
  await shell.runTimer(5000);
  // One screen per stage: every context output at once, in the stage's beat line too.
  assert.equal(stage(), "context");
  assert.match(beat(), /평소와 다른 물건 7종 · 가까운 일정 후보 2건 · 비슷한 다른 집 주문 12건/);
  assert.equal(pane("items").hidden, false);
  assert.match(pane("calendar").innerHTML, /토 14:00–17:00 · 2일 뒤/);
  assert.doesNotMatch(pane("calendar").innerHTML, /판단에 사용/);
  assert.match(pane("similar").innerHTML, /6개 중 4개 같음/);
  assert.equal(pane("slots").hidden, true);
  await shell.runTimer(5000);
  assert.equal(stage(), "intent");
  for (const id of ["items", "similar"]) assert.equal(pane(id).hidden, true);
  assert.match(pane("calendar").innerHTML, /판단에 사용[\s\S]*케이크 토퍼/);
  assert.doesNotMatch(pane("calendar").innerHTML, /가족 모임/);
  assert.match(pane("slots").innerHTML, /가구 유형/);
  assert.match(pane("intent").innerHTML, /디즈니 공주[\s\S]*준비와 따로 본 물건[\s\S]*세탁 세제/);
  assert.doesNotMatch(shell.byId("phone-content").innerHTML, /준비 카드 알림/);
  await shell.runTimer(5000);
  assert.equal(stage(), "tasks");
  assert.match(beat(), /할 일 4개 · 냉장고 안내 2개/);
  assert.match(shell.byId("phone-content").innerHTML, /id="card-notification" data-expected>\s*준비 카드 알림/);
  assert.equal(shell.byId("next").disabled, true);

  shell.byId("card-notification").onclick();
  assert.equal(stage(), "tasks");
  await shell.runTimer(5000);
  assert.equal(stage(), "plan");
  for (const { text } of card.lines) assert.ok(shell.byId("stage-copy").innerHTML.includes(text));
  assert.match(shell.byId("phone-content").innerHTML, /data-reaction="line_off"/);
  assert.doesNotMatch(shell.byId("phone-content").innerHTML, /준비 카드 알림/);
  assert.equal(shell.byId("phone-map").disabled, true);
  await shell.runTimer(800);
  assert.equal(shell.byId("phone-map").disabled, false);
  assert.equal(stage(), "plan");
  assert.equal(shell.byId("next").disabled, true);
  shell.byId("phone-map").onclick();
  assert.equal(shell.byId("home").hidden, false);
  assert.match(shell.byId("phone-content").innerHTML, /우리 집/);
});

test("a Server rationale 404 while judging waits at the stage instead of skipping it", async (t) => {
  const { episode, rationale } = birthday();
  const id = episode.episode_id;
  const reading = { ...episode, status: "reading", card_ids: [], item_tasks: [] };
  let evidence = null;
  const shell = await openShell(t, `?episode=${id}`, (path) => {
    if (path === "/demo/api/config") return Response.json({ server: true, household_id: "h_042" });
    if (path.endsWith("/rationale")) return evidence ? Response.json(evidence) : new Response(null, { status: 404 });
    if (path.includes("/cards")) return Response.json({ cards: [] });
    if (path.endsWith(id)) return Response.json(reading);
    return new Response(null, { status: 404 });
  });
  const stage = () => shell.byId("reason-layout").dataset.stage;
  await shell.runFor(30000);
  assert.equal(stage(), "extract");
  assert.match(shell.byId("stage-beat").textContent, /맥락 검색을 기다려요/);
  assert.doesNotMatch(shell.byId("stage-copy").innerHTML, /서버가 아직 이 단계를 내보내지 않아요/);
  evidence = { ...rationale, intents: [], none_reason: null, tasks: [], item_tasks: [], unbundled: [] };
  await shell.runFor(2000);
  assert.equal(stage(), "context");
  await shell.runFor(30000);
  assert.equal(stage(), "context");
  assert.match(shell.byId("stage-beat").textContent, /의도를 기다려요/);
});

test("the presenter log moves on to the plan once the Server finished S5, without a notification tap", async (t) => {
  const { episode, rationale, card } = birthday();
  const id = episode.episode_id;
  const done = (name, done_s, result = {}) => ({ name, state: "done", done_s, llm: null, result });
  const trace = { episode_id: id, status: "notified", mode: "live", at: null, started_at: episode.shared_at,
    elapsed_s: 60, finished: true, stages: [done("s1", 14.8, { items: [] }), done("s2", 16.1), done("s3", 29.5, { bundles: [] }),
      done("s4", 50.2, { drafts: [] }), done("s5", 51, { cards: [card], plan_version: 1, dropped: [] })] };
  const shell = await openShell(t, `?episode=${id}`, (path) => {
    if (path === "/demo/api/config") return Response.json({ server: true, household_id: "h_042" });
    if (path.endsWith("/trace")) return Response.json(trace);
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith(id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  await shell.runFor(40000);
  assert.equal(shell.byId("reason-layout").dataset.stage, "plan");
  assert.match(shell.byId("stage-copy").innerHTML, /S5 계획 확정/);
  // Next is the house, not the phone card; without a Hub that has the plan it says what it waits for.
  assert.equal(shell.byId("next-cue").textContent, "대기 · 집의 계획 수신");
  assert.equal(shell.byId("path-control").hidden, true);

  // Back, then next walks forward again; a finished stage in the bar opens that stage.
  shell.byId("previous").onclick();
  await shell.runFor(10);
  assert.equal(shell.byId("reason-layout").dataset.stage, "tasks");
  assert.equal(shell.byId("next-cue").textContent, "다음: 계획 확정");
  shell.byId("next-cue").onclick();
  await shell.runFor(10);
  assert.equal(shell.byId("reason-layout").dataset.stage, "plan");
  shell.byId("stage-steps").onclick({ target: { closest: () => ({ dataset: { stage: "context" } }) } });
  await shell.runFor(10);
  assert.equal(shell.byId("reason-layout").dataset.stage, "context");
  assert.match(shell.byId("stage-copy").innerHTML, /S2 맥락 검색/);
  assert.equal(shell.byId("next-cue").textContent, "다음: 의도 추론");
  // Stepping back keeps every shown stage ticked: the viewed one takes the ring, none spins.
  const steps = shell.byId("stage-steps").children.slice(0, 5);
  assert.deepEqual(steps.map((node) => node.classList.contains("done")), [true, true, true, true, true]);
  assert.deepEqual(steps.map((node) => node.classList.contains("running")), [false, false, false, false, false]);
  assert.equal(steps.find((node) => node.classList.contains("lit"))?.dataset.stage, "context");
  assert.match(shell.byId("arch").innerHTML, /data-arch="s2"/);
  await shell.runFor(20000);
  assert.equal(shell.byId("reason-layout").dataset.stage, "context");      // no auto-advance after a manual pick
});

for (const [query, app, hidden] of [["", true, false], ["", false, false], ["?phone=0", true, true], ["?phone=0", false, true]]) {
  test(`the right panel follows new household orders with the phone ${hidden ? "hidden" : "visible"} and App build ${app ? "present" : "absent"}`, async (t) => {
    const { episode, rationale, card } = birthday();
    const id = episode.episode_id;
    let list = [{ episode_id: "ep_old", shared_at: "2026-10-14T10:00:00+09:00", status: "judged", item_count: 3, card_ids: [] }];
    const reads = [];
    const shell = await openShell(t, query, (path) => {
      if (path === "/demo/api/config") return Response.json({ server: true, household_id: "h_042", reset: true, app });
      if (path.includes("/episodes?limit=")) return Response.json({ episodes: list, next_before: null });
      if (path.includes("/trace")) { reads.push(path); return new Response(null, { status: 404 }); }
      if (path.endsWith("/rationale")) return Response.json(rationale);
      if (path.includes("/cards")) return Response.json({ cards: [card] });
      if (path.endsWith(id)) return Response.json(episode);
      return new Response(null, { status: 404 });
    });
    assert.equal(shell.byId("phone-dock").hidden, hidden);
    assert.equal(shell.byId("frame").classList.contains("app-phone"), app && !hidden);
    const next = shell.byId("next-cue");
    assert.equal(next.disabled, hidden);
    if (hidden) {
      assert.equal(next.textContent, "대기 · 주문 접수");
      shell.byId("files").click = () => assert.fail("opened the upload picker");
      await next.onclick();
      shell.pressKey(" ");
    }
    await shell.runFor(4000);
    assert.equal(reads.length, 0);                       // the order that was there before the page is not followed
    list = [{ episode_id: id, shared_at: episode.shared_at, status: "received", item_count: 0, card_ids: [] }, ...list];
    await shell.runFor(2000);
    assert.ok(reads.some((path) => path.includes(`/episodes/${id}/trace`)), reads.join(","));
  });
}

test("a finished live run can be kept for the replay from the log head", async (t) => {
  const { episode, rationale, card } = birthday();
  const id = episode.episode_id;
  const done = (name, done_s, result = {}) => ({ name, state: "done", done_s, llm: null, result });
  const trace = { episode_id: id, status: "notified", mode: "live", at: null, started_at: episode.shared_at,
    elapsed_s: 60, finished: true, stages: [done("s1", 14.8, { items: [] }), done("s2", 16.1), done("s3", 29.5, { bundles: [] }),
      done("s4", 50.2, { drafts: [] }), done("s5", 51, { cards: [card], plan_version: 1, dropped: [] })] };
  const kept = [];
  const shell = await openShell(t, `?episode=${id}`, (path, options) => {
    if (path === "/demo/api/config") return Response.json({ server: true, household_id: "h_042", reset: true });
    if (options?.method === "POST" && path.startsWith("/demo/api/keep/")) {
      kept.push(path);
      return Response.json({ episode_id: id, kept: true });
    }
    if (path.endsWith("/trace")) return Response.json(trace);
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith(id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  assert.equal(shell.byId("replay-top").hidden, false);
  await shell.runFor(40000);
  const copy = shell.byId("stage-copy");
  assert.match(copy.innerHTML, /data-keep[^>]*>재현용 보관</);
  copy.onclick({ target: { closest: (selector) => selector === "[data-keep]" ? {} : null } });
  await shell.runFor(10);
  assert.deepEqual(kept, [`/demo/api/keep/${id}`]);
  assert.match(copy.innerHTML, /재현용 보관됨/);
});

test("a kept run replays by trace time at the chosen speed and opens a read-only house preview", async (t) => {
  const { episode, card, hubPlan } = birthday();
  const id = episode.episode_id;
  const ends = { s1: 14.8, s2: 16.1, s3: 29.5, s4: 50.2, s5: 51 };
  const asked = [];
  const calls = [];
  const traceAt = (at) => ({ episode_id: id, status: "notified", mode: "replay", at, started_at: episode.shared_at,
    elapsed_s: at, finished: at >= 51, stages: Object.entries(ends).map(([name, end], index, all) => {
      const before = index ? all[index - 1][1] : 0;
      const state = end <= at ? "done" : before <= at ? "running" : "pending";
      return { name, state, done_s: state === "done" ? end : null, llm: null,
        result: state !== "done" ? null : name === "s5" ? { cards: [card], plan_version: 1, dropped: [], preview_plan: hubPlan } : {} };
    }) });
  const shell = await openShell(t, `?replay_episode=${id}&speed=4&phone=0`, (path, options) => {
    calls.push([path, options?.method ?? "GET"]);
    if (path === "/demo/api/config") return Response.json({ server: true, household_id: "h_042", reset: true, app: true });
    if (path === `/demo/api/photos/${id}`) return Response.json({ count: 1 });
    if (path.includes("/trace")) {
      const at = Number(new URL(path, "http://x").searchParams.get("at"));
      asked.push(at);
      return Response.json(traceAt(at));
    }
    return new Response(null, { status: 404 });
  });
  const stage = () => shell.byId("reason-layout").dataset.stage;
  assert.equal(shell.byId("reset-top").hidden, true);
  assert.equal(shell.byId("replay-top").textContent, "재현 중 · 4×");
  assert.ok(shell.byId("frame").classList.contains("server-replay"));
  assert.equal(shell.byId("phone-dock").hidden, false);
  assert.equal(shell.byId("frame").classList.contains("app-phone"), false);
  await shell.runFor(3000);
  // At 4x, 3 seconds in is 12 seconds of the run: S1 still running.
  assert.ok(asked.at(-1) >= 8 && asked.at(-1) <= 13, String(asked.at(-1)));
  assert.notEqual(stage(), "plan");
  assert.match(shell.byId("stage-copy").innerHTML, /재현 · /);
  assert.match(shell.byId("stage-copy").innerHTML, /4×/);
  assert.ok(shell.byId("replay-phone").innerHTML.includes(`/demo/api/photos/${id}/1`));
  await shell.runFor(60000);
  assert.equal(stage(), "plan");
  assert.ok(asked.every((at, index) => index === 0 || at >= asked[index - 1]));
  assert.doesNotMatch(shell.byId("stage-copy").innerHTML, /data-keep/);
  const next = shell.byId("next-cue");
  assert.equal(next.textContent, "집에서 계획 보기");
  await next.onclick();
  assert.equal(shell.byId("home").hidden, false);
  assert.equal(shell.byId("presenter-drawer").hidden, true);
  assert.equal(shell.byId("home-running").textContent, "");
  assert.equal(shell.byId("preview-empty").hidden, true);
  const timeline = shell.byId("timeline").innerHTML;
  assert.ok(timeline.indexOf("택배를 들여오면") < timeline.indexOf("12:30"));
  assert.match(timeline, /<time class="timeline-time" datetime="[^"]+">토 12:30<\/time>/);
  const steps = shell.byId("stage-steps");
  const select = (index) => steps.onclick({ target: { closest: () => steps.children[index] } });
  assert.equal(steps.children[5].getAttribute("aria-current"), "step");
  select(1);
  assert.equal(shell.byId("home").hidden, true);
  assert.equal(stage(), "context");
  await shell.runFor(10000);
  assert.equal(stage(), "context");
  select(4);
  assert.equal(stage(), "plan");
  select(5);
  assert.equal(shell.byId("home").hidden, false);
  assert.equal(shell.byId("previous").disabled, false);
  shell.byId("previous").onclick();
  assert.equal(shell.byId("home").hidden, true);
  assert.equal(stage(), "plan");
  await next.onclick();
  await next.onclick();
  assert.notEqual(shell.byId("home-title").textContent, "집에서 계획 보기");
  assert.ok(calls.every(([path, method]) =>
    method === "GET" && (/^\/demo\/api\/(config|photos\/|server\/v1\/demo\/episodes\/)/).test(path)));
});

test("the step bar shows the Server's stage times from the demo trace", async (t) => {
  const { episode, rationale } = birthday();
  const id = episode.episode_id;
  const reading = { ...episode, status: "reading", card_ids: [], item_tasks: [] };
  const trace = { episode_id: id, status: "reading", mode: "live", at: null, started_at: episode.shared_at,
    elapsed_s: 40, finished: false, stages: [
      { name: "s1", state: "done", done_s: 14.8, llm: null }, { name: "s2", state: "done", done_s: 16.1, llm: null },
      { name: "s3", state: "running", done_s: null, llm: null }, { name: "s4", state: "pending", done_s: null, llm: null },
      { name: "s5", state: "pending", done_s: null, llm: null }] };
  const shell = await openShell(t, `?episode=${id}&auto=0`, (path) => {
    if (path === "/demo/api/config") return Response.json({ server: true, household_id: "h_042" });
    if (path.endsWith("/trace")) return Response.json(trace);
    if (path.endsWith("/rationale")) return Response.json({ ...rationale, intents: [], tasks: [], item_tasks: [], unbundled: [] });
    if (path.includes("/cards")) return Response.json({ cards: [] });
    if (path.endsWith(id)) return Response.json(reading);
    return new Response(null, { status: 404 });
  });
  await shell.runTimer(1000);
  const time = (index) => shell.byId("stage-steps").children[index].children[1].textContent;
  // The stepper moves with the stage on screen: S1 is shown, so S2's result waits unticked until it is shown.
  assert.equal(time(0), "14.8초");
  assert.equal(time(1), "결과 도착");          // S2 is the one being analysed on screen (spinner)
  assert.equal(time(2), "");                   // S3 runs at the Server but waits grey until S2 is shown
  assert.equal(time(3), "");
  assert.ok(shell.byId("stage-steps").children[0].classList.contains("done"));
  assert.ok(!shell.byId("stage-steps").children[1].classList.contains("done"));
  // The terminal still shows S1, while the stepper and architecture both highlight the S2 spinner.
  const steps = shell.byId("stage-steps").children;
  assert.ok(steps[1].classList.contains("lit"));
  assert.ok(steps[1].classList.contains("running"));
  assert.equal(shell.byId("arch").hidden, false);
  assert.match(shell.byId("arch").innerHTML, /data-arch="s2"/);
  shell.byId("stage-steps").onclick({ target: { closest: () => ({ dataset: { stage: "context" } }) } });
  assert.ok(steps[2].classList.contains("lit"));
  assert.ok(steps[2].classList.contains("running"));
  assert.match(shell.byId("arch").innerHTML, /data-arch="s3"/);
});

test("the live scene holds on evidence until the fixture publishes intent and tasks", async (t) => {
  const { episode, rationale } = birthday();
  const id = episode.episode_id;
  const reading = { ...episode, status: "reading", card_ids: [], item_tasks: [] };
  const evidence = { ...rationale, intents: [], tasks: [], item_tasks: [], unbundled: [] };
  let payload = null;
  let detail = reading;
  const shell = await openShell(t, `?episode=${id}&auto=0`, (path) => {
    if (path === "/demo/api/config") return Response.json({ server: true, fixture: true, household_id: "h_042" });
    if (path.endsWith("/rationale")) return payload ? Response.json(payload) : new Response(null, { status: 404 });
    if (path.includes("/cards")) return Response.json({ cards: [] });
    if (path.endsWith(id)) return Response.json(detail);
    return new Response(null, { status: 404 });
  });
  const next = shell.byId("next");
  next.onclick();
  assert.equal(next.disabled, true);
  assert.equal(shell.byId("judgment-calendar").hidden, true);
  payload = evidence;
  await shell.runTimer(1000);
  next.onclick();
  assert.equal(next.disabled, true);
  assert.match(shell.byId("stage-beat").textContent, /비슷한 다른 집 주문 12건/);
  assert.equal(shell.byId("judgment-similar").hidden, false);
  assert.doesNotMatch(shell.byId("judgment-calendar").innerHTML, /판단에 사용/);
  assert.equal(shell.byId("judgment-slots").hidden, true);

  payload = { ...rationale, tasks: [], item_tasks: [] };
  await shell.runTimer(1000);
  next.onclick();
  assert.match(shell.byId("judgment-calendar").innerHTML, /판단에 사용/);
  assert.equal(next.disabled, true);
  assert.equal(shell.byId("judgment-slots").hidden, false);
  assert.equal(shell.byId("judgment-intent").hidden, false);

  payload = rationale;
  detail = { ...episode, status: "judged" };
  await shell.runTimer(1000);
  next.onclick();
  assert.equal(shell.byId("reason-layout").dataset.stage, "tasks");
  assert.match(shell.byId("stage-beat").textContent, /할 일 4/);
});

test("an out-of-order burst waits for extraction and then preserves every live beat", async (t) => {
  const { episode, rationale, card } = birthday();
  const id = episode.episode_id;
  const detail = Promise.withResolvers();
  const shell = await openShell(t, `?episode=${id}`, (path) => {
    if (path === "/demo/api/config") return Response.json({ server: true, household_id: "h_042" });
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith(id)) return detail.promise;
    return new Response(null, { status: 404 });
  });
  const stage = () => shell.byId("reason-layout").dataset.stage;
  assert.equal(stage(), "share");
  assert.ok(shell.byId("stage-steps").children.every((step) => !step.classList.contains("done")));
  await shell.runTimer(5000);
  assert.match(shell.byId("stage-beat").textContent, /추출을 기다려요/);
  detail.resolve(Response.json(episode));
  await settle();
  for (const [dwell, expected] of [[120, "extract"], [5000, "context"], [5000, "intent"], [5000, "tasks"]]) {
    await shell.runTimer(dwell);
    assert.equal(stage(), expected);
  }
  assert.match(shell.byId("phone-content").innerHTML, /준비 카드 열기|준비 카드 알림/);
});

test("a new live share clears old data and records arrivals across a 503 and a timeout", async (t) => {
  const previous = birthday();
  const nextId = "ep_9150";
  const episode = fixture(nextId, "episode");
  const rationale = fixture(nextId, "rationale");
  const { episode_id: oldId } = previous.episode;
  let reads = 0;
  const shell = await openShell(t, `?episode=${oldId}&auto=0`, (path) => {
    if (path === "/demo/api/config") return Response.json({ server: true, household_id: "h_042" });
    if (path === "/demo/api/order") return Response.json({ episode_id: nextId, status: "received" }, { status: 202 });
    if (path.endsWith(oldId)) return Response.json(previous.episode);
    if (path.endsWith(`${oldId}/rationale`)) return Response.json(previous.rationale);
    if (path.includes("/cards")) return Response.json({ cards: [previous.card] });
    if (path.endsWith(nextId)) return Response.json(episode);
    if (path.endsWith(`${nextId}/rationale`)) {
      if (++reads === 1) return new Response(null, { status: 503 });
      if (reads === 2) throw new DOMException("timeout", "TimeoutError");
      return Response.json(rationale);
    }
    return new Response(null, { status: 404 });
  });
  assert.match(shell.byId("phone-content").innerHTML, /케이크 토퍼/);
  shell.byId("files").onchange({ target: { files: [new File(["order image"], "order.png", { type: "image/png" })] } });
  await settle();
  shell.byId("next").onclick();
  assert.match(shell.byId("stage-beat").textContent, /맥락 검색을 기다려요 · 0초.*연결을 다시 확인해요/);
  assert.doesNotMatch(shell.byId("phone-content").innerHTML, /케이크 토퍼/);
  assert.equal(shell.byId("judgment-calendar").hidden, true);
  await shell.runTimer(1000);
  assert.match(shell.byId("stage-beat").textContent, /맥락 검색을 기다려요 · 1초/);
  await shell.runTimer(1000);
  assert.equal(reads, 3);
  shell.byId("next").onclick();
  assert.equal(shell.byId("reason-layout").dataset.stage, "context");
  const run = [...shell.recordings.values()].find((entries) => entries.some(({ kind }) => kind === "share"));
  assert.equal(run[0].data.episode_id, nextId);
  assert.ok(run.every(({ arrived_at, story_at }) => Date.parse(arrived_at) && Date.parse(story_at)));
  assert.ok(run.some(({ kind, data }) => kind === "rationale" && data.episode_id === nextId));
  assert.ok(run.filter(({ kind }) => kind === "cards").every(({ data }) => !data.cards.length));
});

test("the h_051 held recording reaches its card with no rationale available", async (t) => {
  const id = "ep_9120";
  const card = fixture(id, "card.held");
  const plan = fixture(id, "plan.v1");
  const episode = { episode_id: id, household_id: "h_051", shared_at: plan.sent_at, status: "held",
    items: [], item_count: 0, masked_count: 0, item_tasks: [], card_ids: [card.card_id] };
  const shell = await openShell(t, `?episode=${id}&replay=1`, (path) => {
    if (path === "/demo/api/config") return Response.json({ server: true, fixture: true, household_id: "h_051" });
    if (path.includes("/households/h_051/cards")) return Response.json({ cards: [card] });
    if (path.endsWith(id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  await shell.runTimer(5000);
  assert.match(shell.byId("judgment-items-heading").textContent, /저장된 판단 근거가 없어요/);
  assert.equal(shell.byId("stage-beat").textContent, "");
  await shell.runTimer(5000);
  assert.equal(shell.byId("reason-layout").dataset.stage, "plan");
  assert.match(shell.byId("stage-copy").innerHTML, /손님 오기 전 거실 청소/);
  assert.match(shell.byId("stage-copy").innerHTML, /시간을 기다리는 중/);
});

test("the phone shows a line-on conflict and Stop waits for the card poll", async (t) => {
  const { episode, rationale, card } = birthday();
  const clean = card.lines[0];
  clean.state = "off";
  clean.checked = false;
  card.notify = false;
  episode.status = "notified";
  rationale.executions = [];
  const stopPoll = Promise.withResolvers();
  const lineConflict = Promise.withResolvers();
  const reactions = [];
  let stopped = false;
  const shell = await openShell(t, `?episode=${episode.episode_id}&step=5`, (path, options) => {
    if (path === "/demo/api/config") return Response.json({ server: true, household_id: "h_042" });
    if (path === "/demo/api/reaction") {
      const request = JSON.parse(options.body);
      reactions.push(request);
      if (request.reaction === "line_on") return lineConflict.promise;
      stopped = true;
      return Response.json({ ...card, stopped });
    }
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.includes("/cards")) return stopped ? stopPoll.promise : Response.json({ cards: [card] });
    if (path.endsWith(episode.episode_id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  const tap = (reaction, task) => shell.byId("phone-content").onclick({
    target: { closest: () => ({ dataset: { card: card.card_id, reaction, task } }) },
  });
  const phone = () => shell.byId("phone-content").innerHTML;
  assert.match(phone(), /data-reaction="line_on"/);
  const turningOn = tap("line_on", clean.task_id);
  assert.match(phone(), /확인 중/);
  lineConflict.resolve(Response.json({ code: "line_started" }, { status: 409 }));
  await turningOn;
  assert.match(phone(), /이미 시작된 항목은 켤 수 없어요/);
  assert.doesNotMatch(phone(), /data-reaction="line_on"/);
  await tap("line_on", clean.task_id);
  assert.equal(reactions.length, 1);

  const stopping = tap("stop");
  await settle();
  assert.deepEqual(reactions[1], { card_id: card.card_id, reaction: "stop" });
  assert.match(phone(), /중지 확인 중/);
  stopPoll.resolve(Response.json({ cards: [{ ...card, stopped, buttons: [], updated_at: "2026-10-17T14:00:00+09:00" }] }));
  await stopping;
  assert.doesNotMatch(phone(), /data-reaction="stop"/);
});

test("the fixture fast-forwards the quiet window once for the active shared order", async (t) => {
  const { episode } = birthday();
  episode.status = "reading";
  const { episode_id: id } = episode;
  const quietEnd = new Date(Date.parse(episode.shared_at) + 600000).toISOString();
  const clock = { version: 1, real_at: episode.shared_at, story_at: episode.shared_at, rate: 1 };
  t.mock.method(Date, "now", () => Date.parse(episode.shared_at));
  const advances = [];
  const shell = await openShell(t, `?episode=${id}&auto=0`, (path, options) => {
    if (path === "/demo/api/config") return Response.json({ server: true, fixture: true, household_id: "h_042" });
    if (path.endsWith("/demo/clock")) return Response.json(clock);
    if (path.endsWith("/demo/moments")) return Response.json([
      { episode_id: id, kind: "time", event: "judgment.quiet_end", at: quietEnd },
    ]);
    if (path === "/demo/api/clock") {
      advances.push(JSON.parse(options.body));
      return Response.json(clock);
    }
    if (path.includes("/cards")) return Response.json({ cards: [] });
    if (path.endsWith(id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  await shell.runTimer(1000);
  await shell.runTimer(1000);
  assert.deepEqual(advances, [{ advance_to: quietEnd, over_seconds: 1 }]);
});

for (const missing of [404, 405, 501]) {
  test(`the shell stops reading the clock after HTTP ${missing} and retries transient errors`, async (t) => {
    let reads = 0;
    const frame = {
      version: 1, story_at: "2026-10-17T05:00:00Z", real_at: new Date().toISOString(), rate: 1,
    };
    const shell = await openShell(t, "?step=2", (path) => {
      if (path === "/demo/api/config") return Response.json({ server: true, fixture: false });
      if (path === "/demo/api/server/v1/demo/moments") return Response.json([]);
      assert.equal(path, "/demo/api/server/v1/demo/clock");
      switch (++reads) {
        case 1: return new Response(null, { status: 503 });
        case 2: throw new Error("404");
        case 3: return Response.json(frame);
        default: return new Response(null, { status: missing });
      }
    });
    assert.equal(reads, 1);
    for (let expected = 2; expected <= 4; expected++) {
      await shell.runTimer(800);
      assert.equal(reads, expected);
    }
    await shell.runTimer(800);
    assert.equal(reads, 4);
    // The judgment page keeps only 이전 / 다음 at the bottom right; the clock notice belongs to the house page.
    assert.equal(shell.byId("clock-unavailable").hidden, true);
    assert.equal(shell.byId("presenter-drawer").hidden, true);
    assert.equal(shell.byId("presenter-clock").hidden, true);
  });
}

test("the live server advances its published moment through the next route", async (t) => {
  const { episode, rationale, card } = birthday();
  const { episode_id: id } = episode;
  const clock = { version: 1, real_at: episode.shared_at, story_at: episode.shared_at, rate: 1 };
  const moment = { episode_id: id, id: "guest-window", kind: "time", at: card.starts_at };
  const writes = [];
  t.mock.method(Date, "now", () => Date.parse(episode.shared_at));
  const shell = await openShell(t, `?episode=${id}&page=house&auto=0`, (path, options) => {
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json({ ledger: [receipt(episode)] });
    if (path === "/demo/api/server/v1/demo/clock") return Response.json(clock);
    if (path.startsWith("/demo/api/server/v1/demo/moments")) return Response.json([moment]);
    if (options?.method === "POST") {
      writes.push([path, JSON.parse(options.body)]);
      return Response.json(moment);
    }
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith(id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  assert.equal(shell.byId("presenter-clock").hidden, false);
  assert.equal(shell.byId("clock-unavailable").hidden, true);
  shell.byId("presenter-controls").onclick({ target: { closest: () => ({ dataset: { presenter: "clock" } }) } });
  await settle();
  assert.deepEqual(writes, [[`/demo/api/clock/next?episode_id=${id}`, { over_seconds: 1 }]]);
});

test("timed steps remain running until the Simulator journal records them", async (t) => {
  const { episode, rationale, hub, facts, viewer, devices, relations } = sceneFixture();
  const { episode_id: id } = episode;
  const { card } = birthday();
  const delivered = facts.find(({ event }) => event === "package.brought_in");
  const clean = relations["t_clean#1"];
  const safe = relations["t_safe#2"];
  const safetyReadBack = safe.observed;
  safe.observed = [];
  relations["t_oven#4"].observed = [];
  const moments = [clean, safe].map(({ trigger }) => ({ at: trigger.time, kind: "time" }));
  const start = delivered.at;
  let clock = { version: 1, real_at: start, story_at: start, rate: 1 };
  t.mock.method(Date, "now", () => Date.parse(start));
  const writes = [];
  const visible = [];
  const worldChanges = [];
  const journal = stubJournal();
  const shell = await openShell(t, `?episode=${id}&page=house&auto=0`, (path, options) => {
    if (path.startsWith("/demo/api/sim/journal?")) return journal(path, visible, worldChanges);
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, fixture: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json(hub);
    if (path === "/demo/api/sim/viewer") return new Response(viewer(visible));
    if (path === "/demo/api/sim/snapshot") return Response.json({ devices });
    if (path.endsWith("/demo/clock")) return Response.json(clock);
    if (path.endsWith("/demo/moments")) return Response.json(moments);
    if (path === "/demo/api/clock") {
      const { advance_to } = JSON.parse(options.body);
      writes.push(advance_to);
      clock = { ...clock, version: clock.version + 1, story_at: advance_to };
      return Response.json(clock);
    }
    if (path === "/demo/api/home/delivery") {
      visible.push(delivered);
      return Response.json({ occurred_at: delivered.at });
    }
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith(id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  }, true);
  const press = (presenter, event) => shell.byId("presenter-controls").onclick({
    target: { closest: () => ({ dataset: { presenter, event } }) },
  });
  press("delivery", delivered.event);
  await settle();
  assert.match(shell.byId("home-title").textContent, /택배 들여옴/);

  const advance = async (at) => {
    press("clock");
    await settle();
    assert.equal(writes.at(-1), new Date(Date.parse(at) - 5000).toISOString());
    clock = { ...clock, story_at: new Date(Date.parse(at) + 10000).toISOString() };
    await shell.runTimer(800);
  };
  await advance(clean.trigger.time);
  assert.match(shell.byId("home-title").textContent, /택배 들여옴/);
  assert.equal(shell.byId("home-running").textContent, "실행 중");
  clean.observed = [{
    device: "cleaner_01", cmd: "clean", at: "2026-10-17T12:30:00.038918+09:00",
    values: { job_status: "running" }, revisions: { job_status: "1" },
  }];
  await shell.runTimer(800);
  assert.match(shell.byId("home-title").textContent, /택배 들여옴/);
  assert.equal(shell.byId("home-running").textContent, "실행 중");
  worldChanges.push(...clean.observed);
  await shell.runTimer(800);
  assert.equal(shell.byId("home-title").textContent, "토 12:30 · 기기 상태 변화 · 1개 바뀜");
  assert.equal(shell.byId("home-running").textContent, "");

  await advance(safe.trigger.time);
  assert.match(shell.byId("home-title").textContent, /^토 12:30/);
  safe.operations = safetyReadBack.map(({ device, cmd }) => ({ device, cmd, operation: `op_${device}` }));
  worldChanges.push(...safetyReadBack.map(row => ({ ...row, operation: `op_${row.device}` })));
  await shell.runTimer(800);
  assert.equal(shell.byId("home-title").textContent, "토 13:30 · 기기 상태 변화 · 2개 바뀜");
  assert.equal(shell.byId("home-running").textContent, "");
  await shell.runTimer(800);
  const recorded = [...shell.recordings.values()][0];
  assert.deepEqual(recorded.filter(({ kind }) => kind === "house").map(({ data }) => data.moment.id),
    ["plan", `event:${delivered.event}:${Date.parse(delivered.at)}`, "line:t_clean#1", "line:t_safe#2"]);
  assert.deepEqual(shell.drawn.slice(-2).map(({ moment }) => moment), ["line:t_clean#1", "line:t_safe#2"]);
});

function birthdayCues() {
  const input = sceneFixture();
  const { episode, rationale, ledger, actions, relations } = input;
  const { card } = birthday();
  const chain = buildChain({ episode, rationale, card, hubLedger: ledger, hubPlan: actions });
  const timeline = buildMoments({ chain, wording, relations, actions });
  const guestWindows = { "t_mood#3": relations["t_mood#3"].trigger.window };
  const published = [...input.facts.map(({ event, at }) => ({ event, at })),
    { kind: "time", event: "judgment.quiet_end", at: "2026-10-15T21:10:08+09:00" },
    { kind: "time", at: "2026-10-17T13:40:00+09:00" }];
  return { ...input, card, chain, timeline, guestWindows, published };
}

test("the birthday cues use the card and Hub plan and skip clock stops without scenes", () => {
  const cues = buildPresenterCues({ ...birthdayCues(), path: "house", clock: true });
  assert.deepEqual(cues.map(({ label }) => label), [
    "공유", "준비 카드", "집 보기", "택배 들이기", "12:30", "13:30", "손님 맞이", "14:00", "17:50 일정 끝내기", "7 기록",
  ]);
});

test("without a clock, timed cues are absent and the schedule end still gates the event", () => {
  const cues = buildPresenterCues({ ...birthdayCues(), path: "house", clock: false });
  assert.deepEqual(cues.map(({ label }) => label), [
    "공유", "준비 카드", "집 보기", "택배 들이기", "손님 맞이", "일정 끝내기", "7 기록",
  ]);
  assert.equal(cues.find(({ id }) => id === "event_end").target, Date.parse("2026-10-17T17:00:00+09:00"));
  const input = birthdayCues();
  const shorterEnd = "2026-10-17T14:01:00+09:00";
  input.guestWindows["t_mood#3"] = { ...input.guestWindows["t_mood#3"], to: shorterEnd };
  const shorter = buildPresenterCues({ ...input, path: "house", clock: false });
  assert.equal(shorter.find(({ id }) => id === "event_end").target, Date.parse(shorterEnd));
});

const GUEST_TASK = "t_mood#3";
const GUEST_EVENT = "guest_arrived";

function guestSteps({ chain, relations, guestWindows, published, facts, clock = true }) {
  const timeline = buildMoments({ chain, relations, guestWindows, published: clock ? published : [], facts, wording });
  const cues = buildPresenterCues({ path: "house", chain, guestWindows, published, timeline, clock });
  return { timeline, cues };
}

test("the automatic guest cue and waiting step stay inside the window and before event end", () => {
  const { chain, relations } = birthdayCues();
  const end = "2026-10-17T17:00:00+09:00";
  const from = "2026-10-17T13:30:00+09:00";
  const afterEnd = "2026-10-17T18:00:00+09:00";
  const guestWindows = { [GUEST_TASK]: { from, to: afterEnd } };
  for (const [at, expected] of [["2026-10-17T13:00:00+09:00", Date.parse(from)],
    [end, Date.parse(end) - 5000], [afterEnd, Date.parse(end) - 5000]]) {
    const published = [{ event: GUEST_EVENT, at }, { event: "event_end", at: end }];
    const { timeline, cues } = guestSteps({ chain, relations, guestWindows, published });
    const guest = cues.find(({ id }) => id === GUEST_EVENT);
    const endCue = cues.find(({ id }) => id === "event_end");
    const waiting = timeline.find(({ id }) => id === `waiting:${GUEST_EVENT}`);
    assert.equal(guest.label, "손님 맞이");
    assert.equal(endCue.target, Date.parse(end));
    assert.equal(guest.until, endCue.target);
    assert.ok(guest.target >= Date.parse(from) && guest.target < endCue.target);
    assert.equal(guest.target, expected);
    assert.ok(cues.indexOf(guest) < cues.indexOf(endCue));
    assert.equal(waiting.title, "손님 도착");
    assert.equal(waiting.ready, false);
    assert.equal(Date.parse(waiting.at), guest.target);
    assert.ok(timeline.indexOf(waiting) < timeline.findIndex(({ kind }) => kind === "end"));
  }
});

test("a guest line needs a valid trigger window that opens before event end", () => {
  const { chain, published } = birthdayCues();
  for (const window of [undefined,
    { from: "2026-10-17T15:00:00+09:00", to: "2026-10-17T14:00:00+09:00" },
    { from: "2026-10-17T17:00:00+09:00", to: "2026-10-17T18:00:00+09:00" }]) {
    const guestWindows = { [GUEST_TASK]: window };
    const { timeline, cues } = guestSteps({ chain, guestWindows, published });
    assert.ok(!cues.some(({ id }) => id === GUEST_EVENT));
    assert.ok(!timeline.some(({ event, kind }) => event === GUEST_EVENT || kind === "guests"));
  }
});

function withoutGuestLine(chain) {
  return { ...chain, cards: chain.cards.map((card) => ({
    ...card, lines: card.lines.filter(({ when }) => when?.event !== GUEST_EVENT),
  })) };
}

test("a published guest time and a leftover Hub window cannot create a guest step without a card line", () => {
  const input = birthdayCues();
  const { timeline, cues } = guestSteps({ ...input, chain: withoutGuestLine(input.chain), facts: [] });
  assert.ok(!cues.some(({ id }) => id === GUEST_EVENT));
  assert.ok(!timeline.some(({ event, kind }) => event === GUEST_EVENT || kind === "guests"));
  assert.ok(cues.some(({ id }) => id === "event_end"));
});

test("an observed guest arrival with no guest line keeps its time even after event end", () => {
  const input = birthdayCues();
  const at = "2026-10-17T18:00:00+09:00";
  const facts = [input.facts.find(({ event }) => event === "event_end"), { event: GUEST_EVENT, at }];
  for (const clock of [true, false]) {
    const { timeline, cues } = guestSteps({ ...input, chain: withoutGuestLine(input.chain), facts, clock });
    const guests = timeline.filter(({ kind }) => kind === "guests");
    assert.deepEqual(guests.map(({ at, ready, title }) => [at, ready, title]), [[at, true, "손님 도착"]]);
    assert.ok(timeline.indexOf(guests[0]) > timeline.findIndex(({ kind }) => kind === "end"));
    const guest = cues.find(({ id }) => id === GUEST_EVENT);
    assert.equal(guest.at, Date.parse(at));
    assert.equal(guest.label, "손님 도착");
    assert.equal(guest.target, undefined);
    assert.ok(cues.indexOf(guest) > cues.findIndex(({ id }) => id === "event_end"));
  }
});

test("cue keys send once, wait for observations and reach the scheduled time before ending", async (t) => {
  const { episode, rationale, card, hub, facts, viewer, devices, relations, published } = birthdayCues();
  const { episode_id: id } = episode;
  const start = episode.shared_at;
  let clock = { version: 1, real_at: start, story_at: start, rate: 1 };
  t.mock.method(Date, "now", () => Date.parse(start));
  const commands = [];
  const visible = [];
  const restores = [];
  const delivery = Promise.withResolvers();
  const [delivered, guests, , end] = facts;
  const observations = Object.fromEntries(Object.entries(relations).map(([id, line]) => [id, line.observed]));
  observations["t_clean#1"] = [{
    device: "cleaner_01", cmd: "clean", at: relations["t_clean#1"].trigger.time,
    values: { job_status: "running" }, revisions: { job_status: "1" },
  }];
  for (const id of ["t_clean#1", "t_safe#2", "t_mood#3", "t_oven#4"]) relations[id].observed = [];
  const journal = stubJournal();
  const shell = await openShell(t, `?episode=${id}&page=house&auto=0`, (path, options) => {
    if (path.startsWith("/demo/api/sim/journal?")) return journal(path, visible, [...Object.values(relations).flatMap(line => line.observed), ...restores]);
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, fixture: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json(hub);
    if (path === "/demo/api/sim/viewer") return new Response(viewer(visible));
    if (path === "/demo/api/sim/snapshot") return Response.json({ devices });
    if (path.endsWith("/demo/clock")) return Response.json(clock);
    if (path.endsWith("/demo/moments")) return Response.json(published);
    if (path === "/demo/api/clock") {
      const { advance_to } = JSON.parse(options.body);
      commands.push(advance_to);
      clock = { ...clock, version: clock.version + 1, story_at: advance_to };
      return Response.json(clock);
    }
    if (path.startsWith("/demo/api/home/")) {
      commands.push(path.split("/").at(-1));
      if (path.endsWith("/delivery")) return delivery.promise;
      const fact = path.endsWith("/event_end") ? end : guests;
      assert.ok(Date.parse(clock.story_at) >= Date.parse(fact.at));
      visible.push(fact);
      return Response.json({ occurred_at: fact.at });
    }
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith(id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  const cue = shell.byId("next-cue");
  await shell.runTimer(800);
  assert.equal(cue.textContent, "다음: 택배 들이기");
  shell.pressKey(" ");
  shell.pressKey("ArrowRight");
  await settle();
  assert.equal(shell.byId("home-running").textContent, "실행 중");
  assert.equal(cue.disabled, true);
  // The clock first moves to the next day (or just before the first timed task), then the parcel comes in.
  assert.equal(commands.length, 1);
  assert.ok(Date.parse(commands[0]) > Date.parse(start));
  await shell.runTimer(1300);
  await settle();
  delivery.resolve(Response.json({ applied: true }));
  await settle();
  shell.pressKey("ArrowRight");
  await settle();
  assert.deepEqual(commands.slice(1), ["delivery"]);
  visible.push(delivered);
  await shell.runFor(800);

  async function cueAt(label, at) {
    assert.equal(cue.textContent, `다음: ${label}`);
    shell.pressKey("ArrowRight");
    await settle();
    assert.equal(commands.at(-1), new Date(at).toISOString());
    assert.equal(cue.disabled, true);
    if (label.includes("맞이") || label.includes("끝내기")) await shell.runTimer(1300);
  }
  async function timedLine(label, id) {
    const { trigger } = relations[id];
    await cueAt(label, trigger.time);
    assert.equal(shell.byId("home-running").textContent, "실행 중");
    const count = commands.length;
    shell.pressKey(" ");
    await settle();
    assert.equal(commands.length, count);
    relations[id].observed = observations[id];
    await shell.runTimer(800);
  }
  await timedLine("12:30", "t_clean#1");
  await timedLine("13:30", "t_safe#2");
  await cueAt("손님 맞이", guests.at);
  assert.equal(commands.at(-1), "guests_arrive");
  assert.equal(cue.disabled, true);
  assert.match(shell.byId("timeline").innerHTML.match(/aria-current="step"[^>]*>[\s\S]*?<\/button>/)[0], /손님 도착/);
  relations["t_mood#3"].observed = observations["t_mood#3"];
  await shell.runTimer(800);
  assert.equal(cue.textContent, "다음: 손님 맞이 준비");
  const beforeMood = commands.length;
  await cue.onclick();
  assert.equal(commands.length, beforeMood);
  assert.match(shell.byId("timeline").innerHTML.match(/aria-current="step"[^>]*>[\s\S]*?<\/button>/)[0], /공주 분위기/);
  await timedLine("14:00", "t_oven#4");
  // The party scene is still on the TV, so the end waits for the restore.
  const tv = observations["t_mood#3"].find(({ cmd }) => cmd === "play_mood");
  const display = devices.find(({ logical_id }) => logical_id === tv.device);
  display.values = { ...tv.values };
  await cueAt("17:50 일정 끝내기", end.at);
  assert.equal(shell.byId("home-running").textContent, "실행 중");
  display.values = { play_mood: null };
  restores.push(...observations["t_mood#3"].map(row => ({ ...row, at: end.at,
    values: Object.fromEntries(Object.keys(row.values).map(key => [key, null])) })));
  await shell.runTimer(800);
  assert.deepEqual(commands, [
    commands[0], "delivery", ...["t_clean#1", "t_safe#2"].map((id) => new Date(relations[id].trigger.time).toISOString()),
    new Date(guests.at).toISOString(), "guests_arrive", new Date(relations["t_oven#4"].trigger.time).toISOString(),
    new Date(end.at).toISOString(), "event_end",
  ]);
  assert.equal(cue.textContent, "다음: 7 기록");
  shell.pressKey("ArrowLeft");
  assert.equal(cue.textContent, "다음: 17:50 일정 끝내기");
  await cue.onclick();
  assert.equal(cue.textContent, "다음: 7 기록");
  assert.equal(commands.filter((command) => command === "event_end").length, 1);
  await cue.onclick();
  assert.match(cue.textContent, /대기 · 관찰 결과와 이 집의 기억/);
  assert.equal(cue.disabled, true);
  await settle();
});

test("Next and the active timeline cell update even when a scene layer throws", async (t) => {
  const { episode, rationale, card, hub, facts, devices, relations } = sceneFixture();
  const journal = stubJournal();
  const error = t.mock.method(console, "error", () => {});
  const shell = await openShell(t, "?episode=ep_9031&page=house", (path) => {
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json(hub);
    if (path === "/demo/api/sim/snapshot") return Response.json({ devices });
    if (path === "/demo/api/sim/viewer") return new Response('<div id="viewer-markers"></div>');
    if (path.startsWith("/demo/api/sim/journal?")) return journal(path, facts, Object.values(relations).flatMap(line => line.observed));
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith("/ep_9031")) return Response.json(episode);
    return new Response(null, { status: 404 });
  }, true, { applyScene() { throw new TypeError("next.place is not a function"); } });
  const next = shell.byId("next-cue");
  const selected = () => shell.byId("timeline").innerHTML.match(/aria-current="step"[^>]*>[\s\S]*?<\/button>/)?.[0];
  for (const title of [/택배 들여옴/, /아이 안전 모드/, /손님 도착/, /공주 분위기/]) {
    await next.onclick();
    assert.match(selected(), title);
  }
  assert.equal(error.mock.callCount(), 4);
  assert.equal(next.textContent, "다음: 14:00");
});

test("Next takes separate same-time steps only after the house view reaches their journal revision", async (t) => {
  const { episode, rationale, card, hub, facts, devices, relations } = sceneFixture();
  const [delivery] = facts;
  card.lines = card.lines.filter(line => line.task_id !== "t_mood#3");
  delete relations["t_mood#3"];
  const safety = relations["t_safe#2"];
  const oven = relations["t_oven#4"];
  const at = safety.trigger.time;
  card.lines.find(line => line.task_id === "t_oven#4").when.time = oven.trigger.time = at;
  oven.observed[0].at = new Date(Date.parse(at) + 10000).toISOString();
  let viewRevision = 1;
  const writes = [];
  const journal = stubJournal();
  const shell = await openShell(t, "?episode=ep_9031&page=house", (path, options) => {
    if (options?.method === "POST") writes.push(path);
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json(hub);
    if (path.endsWith("/demo/clock")) {
      return Response.json({ version: 1, real_at: new Date().toISOString(), story_at: at, rate: 1 });
    }
    if (path.endsWith("/demo/moments")) return Response.json([]);
    if (path === "/demo/api/sim/snapshot") return Response.json({ devices });
    if (path === "/demo/api/sim/viewer") return new Response(
      `<div id="viewer-markers" data-world-epoch="test" data-world-revision="${viewRevision}"></div>`);
    if (path.startsWith("/demo/api/sim/journal?")) return journal(path, [delivery], [...safety.observed, ...oven.observed]);
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith("/ep_9031")) return Response.json(episode);
    return new Response(null, { status: 404 });
  }, true);
  const next = shell.byId("next-cue");
  const selected = () => shell.byId("timeline").innerHTML.match(/aria-current="step"[^>]*>[\s\S]*?<\/button>/)?.[0];
  await next.onclick();
  assert.match(selected(), /택배 들여옴/);
  assert.match(next.textContent, /대기 · 집 화면 반영/);
  assert.equal(next.disabled, true);
  await next.onclick();
  assert.match(selected(), /택배 들여옴/);

  viewRevision = 3;
  await shell.runTimer(800);
  assert.equal(next.textContent, "다음: 13:30");
  await next.onclick();
  assert.match(selected(), /아이 안전 모드/);

  viewRevision = 4;
  await shell.runTimer(800);
  assert.equal(next.textContent, "다음: 13:30");
  await next.onclick();
  assert.match(selected(), /오븐 컵케이크 설정 대기/);
  assert.deepEqual(writes.filter(path => path.startsWith("/demo/api/home") || path === "/demo/api/clock"), []);
});

test("the next cue shares once, opens the card and enters the observed house", async (t) => {
  const { episode, rationale, card, hub, viewer, devices } = birthdayCues();
  const share = Promise.withResolvers();
  let shares = 0;
  const shell = await openShell(t, "?auto=0", (path) => {
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, fixture: true, household_id: "h_042" });
    if (path === "/demo/api/order") {
      shares++;
      return share.promise;
    }
    if (path === "/demo/api/hub") return Response.json(hub);
    if (path === "/demo/api/sim/viewer") return new Response(viewer([]));
    if (path === "/demo/api/sim/snapshot") return Response.json({ devices });
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith(episode.episode_id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  const cue = shell.byId("next-cue");
  assert.equal(cue.textContent, "다음: 공유");
  const started = cue.onclick();
  shell.pressKey(" ");
  assert.equal(cue.textContent, "대기 · 주문 접수");
  share.resolve(Response.json({ episode_id: episode.episode_id }));
  await started;
  await settle();
  assert.equal(shares, 1);
  assert.equal(cue.disabled, true);
  for (const dwell of [5000, 5000, 5000, 5000, 5000]) await shell.runTimer(dwell);
  assert.equal(cue.textContent, "다음: 준비 카드");
  await cue.onclick();
  await shell.runTimer(800);
  assert.equal(cue.textContent, "다음: 집 보기");
  shell.pressKey("ArrowRight");
  await settle();
  assert.equal(shell.byId("home").hidden, false);
  assert.equal(shell.byId("clock-unavailable").hidden, false);
  assert.equal(cue.textContent, "다음: 택배 들이기");
});

test("read-only rehearsal crosses the observed house moments without posting actions", async (t) => {
  const { episode, rationale, card, hub, viewer, facts, relations } = sceneFixture();
  const { episode_id: id } = episode;
  const writes = [];
  const journal = stubJournal();
  const shell = await openShell(t, `?episode=${id}&replay=1`, (path, options) => {
    if (options?.method === "POST") writes.push(path);
    if (path.startsWith("/demo/api/sim/journal?")) return journal(path, facts, Object.values(relations).flatMap(line => line.observed));
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json(hub);
    if (path === "/demo/api/sim/viewer") return new Response(viewer());
    if (path.endsWith("/memory")) return Response.json(fixture("ep_9031", "memory"));
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith(id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  const progression = [
    [5000, "extract"], [5000, "context"], [5000, "intent"], [5000, "tasks"], [5000, "plan"],
  ];
  for (const [dwell, scene] of progression) {
    await shell.runTimer(dwell);
    assert.equal(shell.byId("reason-layout").dataset.stage, scene);
  }
  assert.doesNotMatch(shell.byId("phone-content").innerHTML, /data-reaction|준비 카드 알림/);
  shell.byId("next").onclick();
  await settle();
  assert.equal(shell.byId("home").hidden, false);
  assert.match(shell.byId("timeline").innerHTML, /<small>꺼짐<\/small>/);
  for (const title of ["택배 들여옴", "기기 상태 변화", "손님 도착",
    "손님 도착", "기기 상태 변화", "사람의 조작", "일정 종료"]) {
    shell.byId("next").onclick();
    await settle();
    assert.equal(shell.byId("home-title").textContent.split(" · ")[1], title);
  }
  shell.byId("next").onclick();
  await settle();
  assert.equal(shell.byId("home").hidden, false);
  assert.equal(shell.byId("home").getAttribute("data-record"), "");
  assert.equal(shell.byId("record-results").hidden, false);
  assert.match(shell.byId("record-results").innerHTML, /일정 시작 후 70분/);
  assert.match(shell.byId("record-results").innerHTML, /2027-04-14까지/);
  shell.byId("previous").onclick();
  assert.equal(shell.byId("record-results").hidden, true);
  assert.equal(shell.byId("home").getAttribute("data-record"), undefined);
  assert.deepEqual(writes, []);
});

test("a live guest moment follows the verified mood change without a room-button press", async (t) => {
  const input = sceneFixture();
  const { episode, rationale, card, hub, facts, viewer, devices, relations } = input;
  const guest = facts.find(({ event }) => event === "guest_arrived");
  const moodLine = relations["t_mood#3"];
  const readBack = moodLine.observed;
  moodLine.observed = [];
  const visible = [];
  const journal = stubJournal();
  const shell = await openShell(t, `?episode=${episode.episode_id}&page=house&auto=0`, (path) => {
    if (path.startsWith("/demo/api/sim/journal?")) return journal(path, visible, Object.values(relations).flatMap(line => line.observed));
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json(hub);
    if (path === "/demo/api/sim/viewer") return new Response(viewer(visible));
    if (path === "/demo/api/sim/snapshot") return Response.json({ devices });
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.endsWith(episode.episode_id)) return Response.json(episode);
    if (path === "/demo/api/home/guests_arrive") {
      visible.push(guest);
      return Response.json({ applied: true, occurred_at: guest.at });
    }
    return new Response(null, { status: 404 });
  }, true);
  shell.byId("presenter-controls").onclick({ target: { closest: () => ({
    dataset: { presenter: "guests_arrive", event: "guest_arrived" },
  }) } });
  await settle();
  assert.match(shell.byId("home-title").textContent, /손님 도착$/);
  assert.equal(shell.worldMarkers.at(-1).querySelectorAll("[data-signal]").at(0).dataset.signal, "presence");
  await shell.runTimer(800);
  assert.match(shell.byId("home-title").textContent, /손님 도착$/);

  moodLine.observed = readBack.slice(0, 1);
  await shell.runTimer(800);
  const chain = buildChain({ ...input, hubLedger: input.ledger });
  const moment = buildMoments({ ...input, chain, wording }).find(({ id }) => id === "line:t_mood#3");
  assert.match(shell.byId("home-title").textContent, /손님 도착 · 1개 바뀜$/);
  assert.match(moment.title, /^TV · .*조명$/);
  const observations = shell.worldMarkers.length;
  moodLine.observed = readBack;
  await shell.runTimer(800);
  assert.equal(shell.worldMarkers.length, observations);

  shell.byId("previous").onclick();
  await shell.runTimer(800);
  assert.match(shell.byId("home-title").textContent, /손님 도착$/);
  assert.equal(shell.worldMarkers.at(-1).querySelectorAll("[data-signal]").at(0).dataset.signal, "presence");
});

test("the presenter alone contacts the operator and each scene sent is recorded", async (t) => {
  const { episode, rationale, card, hub, facts, viewer, devices, relations } = sceneFixture();
  const delivered = facts.find(({ event }) => event === "package.brought_in");
  const fridge = devices.find(({ logical_id }) => logical_id === "fridge_01");
  const notice = relations["t_fridge#5"].observed[0];
  const visible = [];
  const writes = [];
  const journal = stubJournal();
  const shell = await openShell(t, `?episode=${episode.episode_id}&step=5&page=house`, (path, options) => {
    if (options?.method === "POST") writes.push(path);
    if (path.startsWith("/demo/api/sim/journal?")) return journal(path, visible, Object.values(relations).flatMap(line => line.observed));
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json(hub);
    if (path === "/demo/api/sim/viewer") return new Response(viewer(visible).replace(/<\/div>$/,
      `<div data-device="fridge_01" data-values='${JSON.stringify(fridge.values)}'></div></div>`));
    if (path === "/demo/api/sim/snapshot") return Response.json({ devices });
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.endsWith(episode.episode_id)) return Response.json(episode);
    const event = {
      "/demo/api/home/delivery": "package.brought_in", "/demo/api/home/guests_arrive": "guest_arrived",
      "/demo/api/person/mom_light": "person", "/demo/api/home/event_end": "event_end",
    }[path];
    if (event) {
      const fact = facts.find((row) => row.event === event);
      visible.push(fact);
      if (event === "package.brought_in") Object.assign(fridge, { values: notice.values, revisions: notice.revisions });
      return Response.json({ applied: true, ...(event !== "person" ? { occurred_at: fact.at } : {}) });
    }
    return new Response(null, { status: 404 });
  }, true);

  assert.ok(!shell.byId("presenter-controls").hidden);
  assert.deepEqual(shell.drawn, []);
  const waiting = shell.byId("timeline").innerHTML.match(/<li class="delivery-plan">[\s\S]*?<\/li>/)?.[0];
  assert.match(waiting, /disabled[\s\S]*택배 들여옴[\s\S]*냉장고 안내[\s\S]*<small>대기/);
  const navigate = () => shell.byId("next").onclick();
  navigate();
  assert.deepEqual(writes, []);
  assert.ok(shell.drawn.every(({ slots }) => slots.length === 0));
  const presenter = (presenter, event) => shell.byId("presenter-controls").onclick({
    target: { closest: () => ({ dataset: { presenter, event } }) },
  });
  presenter("delivery", "package.brought_in");
  await settle();
  assert.match(shell.byId("home-title").textContent, /택배 들여옴/);
  assert.match(shell.byId("home-title").textContent, /18:05/);
  const timeline = shell.byId("timeline").innerHTML;
  const selected = timeline.match(/<button[^>]+aria-current="step"[^>]*>[\s\S]*?<\/button>/)?.[0];
  assert.match(selected, /택배 들여옴/);
  assert.match(selected, /냉장고 안내/);
  for (const item of rationale.item_tasks) assert.ok(selected.includes(item.text));
  assert.ok(timeline.includes(card.lines.find(line => line.task_id === "t_safe#2").text));
  assert.doesNotMatch(timeline, /기기 \d+개/);
  const scene = shell.drawn.at(-1);
  assert.ok(scene.moment.endsWith(String(Date.parse(delivered.at))));
  assert.deepEqual(scene.slots.map(({ slot }) => slot), ["strawberry", "balloon", "balloon", "cake_topper", "party_hat"]);
  assert.match(scene.artwork.fridge_panel, /^data:image\/svg\+xml,/);
  for (const [name, event] of [["guests_arrive", "guest_arrived"], ["mom_light"], ["event_end", "event_end"]]) {
    presenter(name, event);
    await settle();
  }
  shell.byId("previous").onclick();
  navigate();
  await settle();
  assert.deepEqual(writes, ["/demo/api/home/delivery", "/demo/api/home/guests_arrive",
    "/demo/api/person/mom_light", "/demo/api/home/event_end"]);
  const recorded = [...shell.recordings.values()][0];
  const sceneEntries = recorded.filter(({ kind }) => kind === "scene").map(({ data }) => data);
  assert.ok(sceneEntries.every(({ scene }) => !scene.artwork));
  assert.deepEqual(sceneEntries.find(({ artwork }) => artwork).artwork, { fridge_panel: fridgeValues("strawberry") });
  assert.deepEqual(sceneEntries.map(({ scene, artwork }) => withSceneArtwork(scene, artwork)), shell.drawn);
});

test("the shell passes World observations to the house and closes selection only on a person's advance", async (t) => {
  const { episode, rationale, card, hub, viewer, devices, facts } = sceneFixture();
  let visible = [];
  const journal = stubJournal();
  const shell = await openShell(t, `?episode=${episode.episode_id}&page=house&auto=0`, (path) => {
    if (path.startsWith("/demo/api/sim/journal?")) return journal(path, visible, []);
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json(hub);
    if (path === "/demo/api/sim/viewer") return new Response(viewer(visible));
    if (path === "/demo/api/sim/snapshot") return Response.json({ devices });
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.endsWith(episode.episode_id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  }, true);
  assert.ok(shell.worldMarkers.length > 0);
  assert.equal(shell.worldMarkers.at(-1).querySelectorAll("[data-signal]").length, 0);
  assert.equal(shellScenes.cameras, undefined);
  assert.doesNotMatch(shellHtml, /class="room-key"/);
  visible = [facts.find(({ event }) => event === "package.brought_in")];
  await shell.runTimer(800);
  assert.equal(shell.worldMarkers.at(-1).querySelectorAll("[data-signal]").at(0).dataset.signal, "package");
  assert.equal(shell.selectionCloses.length, 0);
  shell.byId("next").onclick();
  assert.equal(shell.selectionCloses.length, 1);
});

test("a saved run replays the judgment, scene snapshots and ending with upstream fetch blocked", async (t) => {
  const { episode, rationale, card, hubPlan } = birthday();
  const recording = "e".repeat(32);
  const task = rationale.tasks[0];
  const tags = { data: [{ kind: "line", ref: task.task_id, text: task.line, tag: { short: "거실 청소", action: "clean" } }] };
  const requests = [];
  const story_at = "2026-10-17T05:00:20Z";
  const entry = (kind, data) => ({ kind, data, story_at, arrived_at: "2026-11-25T01:22:33Z" });
  const scenes = ["plan", "delivery", "guests", "end"].map((kind) =>
    ({ id: kind, kind, title: wording[kind].title, room: "overview", focusDevices: [] }));
  const artwork = { tv: tvValues("kids_party", { palette: "ocean_blue", motif: { center: "crown" } }) };
  const savedScenes = [
    { scene: { moment: "delivery", slots: [{ slot: "strawberry", params: { placement: "counter" }, anchor: "kitchen" }] } },
    { scene: { moment: "guests", slots: [], artwork: { tv: "data:image/svg+xml;base64,PHN2Zy8+" } } },
    { scene: { moment: "guests", slots: [] }, artwork },
  ];
  const entries = [
    entry("rationale", { ...rationale, observations: [] }),
    entry("cards", { cards: [card] }),
    entry("episode", episode),
    entry("hub", { ledger: [{ kind: "plan", plan_id: episode.episode_id, at: hubPlan.sent_at }] }),
    ...scenes.flatMap((scene) => [
      entry("house", { moment: scene }),
      entry("snapshot", { devices: [], scene: scene.id }),
      entry("viewer", `<div id="viewer-markers"><p>${scene.id}</p></div>`),
      ...savedScenes.filter((input) => input.scene.moment === scene.id).map((input) =>
        entry("scene", { moment: scene, ...input })),
    ]),
    entry("rationale", rationale),
    entry("memory", fixture("ep_9031", "memory")),
    entry("finish", { stage: "record" }),
  ];
  const shell = await openShell(t, `?recording=${recording}`, (path) => {
    requests.push(path);
    if (path === `/demo/api/recordings/${recording}`) {
      return Response.json({ episode_id: episode.episode_id, household_id: "h_042", entries, tags, demo_path: "house" });
    }
    throw new Error(`Unexpected upstream fetch: ${path}`);
  }, true);
  const stage = () => shell.byId("reason-layout").dataset.stage;
  assert.equal(stage(), "extract");
  for (const [dwell, expected] of [[3000, "context"], [3000, "intent"], [3000, "tasks"], [3000, "plan"]]) {
    await shell.runTimer(dwell);
    assert.equal(stage(), expected);
    if (expected === "tasks" || expected === "plan") {
      assert.match(shell.byId("stage-copy").innerHTML, /data-action="clean"/);
    }
  }
  await shell.runTimer(3000);
  assert.equal(shell.byId("home").hidden, false);
  assert.match(shell.byId("viewer-markers").markup, /<p>plan<\/p>/);
  for (const scene of scenes.slice(1)) {
    await shell.runTimer(6500);
    assert.match(shell.byId("viewer-markers").markup, new RegExp(`<p>${scene.id}</p>`));
    assert.equal(shell.byId("view").getAttribute("data-observed"), "");
  }
  assert.equal(shell.byId("home").hidden, false);
  await shell.runTimer(6500);
  assert.equal(stage(), "record");
  assert.match(shell.byId("record-results").innerHTML, /2027-04-14까지/);
  assert.deepEqual(shell.drawn, savedScenes.map(({ scene, artwork }) => withSceneArtwork(scene, artwork)));
  const stepper = shell.byId("stage-steps");
  const select = index => stepper.onclick({ target: { closest: () => stepper.children[index] } });
  select(5);
  shell.byId("previous").onclick();
  select(1);
  assert.equal(stepper.children[1].getAttribute("aria-current"), "step");
  select(6);
  assert.equal(stepper.children[6].getAttribute("aria-current"), "step");
  assert.match(shell.byId("record-results").innerHTML, /2027-04-14까지/);
  assert.deepEqual(requests, [`/demo/api/recordings/${recording}`]);
});

test("groceries progress from the case evidence to the no-intent verdict and item notices", async (t) => {
  const id = "ep_9150";
  const episode = fixture(id, "episode");
  const rationale = fixture(id, "rationale");
  const shell = await openShell(t, `?episode=${id}&auto=0&replay=1`, (path) => {
    if (path === "/demo/api/config") return Response.json({ server: true, household_id: "h_042" });
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.includes("/cards")) return Response.json({ cards: [] });
    if (path.endsWith(id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  const next = shell.byId("next");
  for (let i = 0; i < 2; i++) next.onclick();
  assert.equal(shell.byId("reason-layout").dataset.stage, "context");
  assert.equal(shell.byId("judgment-intent").hidden, true);
  next.onclick();
  assert.equal(shell.byId("judgment-slots").hidden, true);
  assert.match(shell.byId("judgment-intent").innerHTML, /의도 없음[\s\S]*준비와 따로 본 물건/);
  next.onclick();
  assert.match(shell.byId("stage-copy").innerHTML, /집 준비 0개 · 냉장고 안내 2개/);
});

test("an item-only replay ends at the plan with its Hub receipt", async (t) => {
  const id = "ep_91502";
  const episode = { ...fixture("ep_9150", "episode"), episode_id: id };
  const rationale = { ...fixture("ep_9150", "rationale"), episode_id: id };
  const hub = { ledger: [{ kind: "plan", plan_id: id, what: "계획 받음", at: episode.shared_at }] };
  const shell = await openShell(t, `?episode=${id}&step=6&replay=1`, (path) => {
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json(hub);
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.endsWith("/cards")) return Response.json({ cards: [] });
    if (path.endsWith(id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  assert.equal(shell.byId("home").hidden, true);
  assert.equal(shell.byId("reason").hidden, false);
  assert.equal(shell.byId("next").disabled, true);
  assert.equal(shell.byId("phone-map").disabled, true);
  assert.ok(shell.byId("stage-steps").children[5].classList.contains("done"));
  assert.match(shell.byId("stage-copy").innerHTML, /계획 받음/);
});

test("house card reads update the phone without the Hub and ignore an older response", async (t) => {
  const { episode, rationale, card } = birthday();
  const updated = structuredClone(card);
  updated.updated_at = "2026-10-17T14:20:00+09:00";
  updated.lines[3].state = "off";
  updated.lines[3].checked = false;
  updated.lines[3].end_state = "restored";
  const initialRead = Promise.withResolvers();
  const shell = await openShell(t, `?episode=${episode.episode_id}&step=5&page=house`, (path) => {
    if (path === "/demo/api/config") return Response.json({ server: true, hub: false, household_id: "h_042" });
    if (path.includes("/cards?")) return Response.json({ cards: [updated] });
    if (path.endsWith("/cards")) return initialRead.promise;
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.endsWith(episode.episode_id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  const phone = shell.byId("phone-content");
  assert.match(phone.innerHTML, /꺼짐 · 원래대로 돌렸어요/);
  initialRead.resolve(Response.json({ cards: [card] }));
  await settle();
  assert.match(phone.innerHTML, /꺼짐 · 원래대로 돌렸어요/);
});

test("the oven switch uses the App route and leaves the selected World moment in view", async (t) => {
  const { episode, rationale, card, hub, relations } = sceneFixture();
  episode.status = "notified";
  rationale.observations = [];
  const oven = card.lines.find(({ task_id }) => task_id.startsWith("t_oven#"));
  oven.checked = true;
  oven.state = "done";
  oven.end_state = null;
  const writes = [];
  let ignoreReaction = true;
  const journal = stubJournal();
  const shell = await openShell(t, `?episode=${episode.episode_id}&step=5&page=house`, (path, options) => {
    if (options?.method === "POST") writes.push([path, JSON.parse(options.body)]);
    if (path.startsWith("/demo/api/sim/journal?")) return journal(path, [], Object.values(relations).flatMap(line => line.observed));
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json(hub);
    if (path === "/demo/api/reaction") {
      if (ignoreReaction) return Response.json({ ...card, stopped: true });
      oven.state = "off";
      oven.checked = false;
      oven.end_state = "restored";
      return Response.json(card);
    }
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.endsWith(episode.episode_id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  const next = () => shell.byId("next").onclick();
  next();
  next();
  assert.match(shell.byId("home-title").textContent, /^토 14:00 · 기기 상태 변화/);
  assert.deepEqual(writes, []);
  const switchOven = () => shell.byId("phone-content").onclick({
    target: { closest: () => ({ dataset: { card: card.card_id, task: oven.task_id, reaction: "line_off" } }) },
  });
  await switchOven();
  assert.match(shell.byId("phone-content").innerHTML, /꺼짐 상태를 확인하지 못했어요/);
  ignoreReaction = false;
  await switchOven();
  assert.deepEqual(writes, Array.from({ length: 2 }, () =>
    ["/demo/api/reaction", { card_id: card.card_id, task_id: oven.task_id, reaction: "line_off" }]));
  assert.match(shell.byId("home-title").textContent, /^토 14:00 · 기기 상태 변화/);
  assert.match(shell.byId("phone-content").innerHTML, /꺼짐 · 원래대로 돌렸어요/);
});

for (const status of [200, 503]) {
  test(`the replay record distinguishes a ${status} memory response from loading`, async (t) => {
    const { episode, rationale, card } = birthday();
    const memory = Promise.withResolvers();
    const journal = stubJournal();
    const shell = await openShell(t, `?episode=${episode.episode_id}&step=7&replay=1`, (path) => {
      if (path.startsWith("/demo/api/sim/journal?")) return journal(path, sceneFixture().facts, []);
      if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
      if (path === "/demo/api/hub") return Response.json({ ledger: [receipt(episode)] });
      if (path === "/demo/api/sim/viewer") return new Response(sceneFixture().viewer());
      if (path.endsWith("/memory")) return memory.promise;
      if (path.endsWith("/rationale")) return Response.json(rationale);
      if (path.endsWith("/cards")) return Response.json({ cards: [card] });
      if (path.endsWith(episode.episode_id)) return Response.json(episode);
      return new Response(null, { status: 404 });
    });
    const copy = shell.byId("phone-content");
    assert.match(copy.innerHTML, /기억을 불러오는 중이에요/);
    assert.match(shell.byId("stage-beat").textContent, /관찰 결과를 기다려요/);
    assert.equal(shell.byId("reason").hidden, true);
    memory.resolve(Response.json({ household_id: "h_042", intents: [] }, { status }));
    await settle();
    assert.match(copy.innerHTML, status === 200 ? /저장된 기억이 없어요/ : /기억을 불러오지 못했어요/);
    assert.doesNotMatch(copy.innerHTML, /기억을 불러오는 중이에요/);
    assert.equal(shell.byId("reason").hidden, true);
    assert.equal(shell.byId("record-results").hidden, status !== 200);
  });
}

test("the fridge door gets one representative item for shared advice without changing the guidance list", async (t) => {
  const { episode, rationale, card } = birthday();
  const shared = "냉동실에 두었다가 목요일 밤에 냉장실로 옮겨 해동해 주세요.";
  const separate = "씻지 않고 냉장 보관해 주세요.";
  const itemTasks = [
    { task_id: "pizza#1", item: "피자", text: shared, state: "done" },
    { task_id: "cake#2", item: "생크림 케이크", text: shared, state: "done" },
    { task_id: "fruit#3", item: "딸기", text: separate, state: "done" },
  ];
  episode.item_tasks = rationale.item_tasks = itemTasks;
  let doorItems;
  const { viewer, devices } = sceneFixture();
  await openShell(t, `?episode=${episode.episode_id}&page=house&auto=0`, (path) => {
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json({ ledger: [receipt(episode)] });
    if (path === "/demo/api/sim/viewer") return new Response(viewer());
    if (path === "/demo/api/sim/snapshot") return Response.json({ devices });
    if (path.endsWith("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.endsWith(episode.episode_id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  }, true, { onFridgeNoticeItems(items) { doorItems = items; } });
  assert.deepEqual(doorItems, new Map([[shared, "피자"], [separate, "딸기"]]));
  assert.deepEqual(buildChain({ episode, rationale, card }).item_tasks, itemTasks);
});

test("the house phone shows item guidance separately through waiting, release and closure", async (t) => {
  const { episode, rationale, card } = birthday();
  episode.status = "notified";
  const notice = episode.item_tasks[0];
  episode.item_tasks = [notice];
  notice.state = "scheduled";
  const shell = await openShell(t, `?episode=${episode.episode_id}&step=5&page=house`, (path) => {
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json({ ledger: [receipt(episode)] });
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.endsWith(episode.episode_id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  const markup = () => shell.byId("phone-content").innerHTML;
  assert.match(markup(), /준비 카드[\s\S]*<section class="app-card notice-card"><h3>냉장고 안내/);
  assert.match(markup(), /택배를 집 안으로 들이면 안내를 볼 수 있어요/);
  assert.ok(!markup().includes(notice.text));

  notice.state = "done";
  for (let i = 0; i < 4; i++) await shell.runTimer(800);
  assert.ok(markup().includes(notice.text));
  assert.match(markup(), /<small>완료<\/small>/);

  episode.status = "closed";
  for (let i = 0; i < 4; i++) await shell.runTimer(800);
  assert.match(markup(), /품목 안내가 종료됐어요/);
  assert.ok(!markup().includes(notice.text));
});

test("the record shows both card observations in card order", async (t) => {
  const { episode, rationale, card } = birthday();
  const second = { ...card, card_id: "nc_332", text: "두 번째 준비",
    lines: [{ ...card.lines[0], task_id: "t_second#7", text: "두 번째 할 일" }] };
  episode.card_ids.push(second.card_id);
  rationale.observations.unshift({ card_id: second.card_id, verdict: "stopped", task_feedback: [
    { task_id: "t_second#7", user: "off", when: "during_run", actions: [] },
  ] });
  const journal = stubJournal();
  const shell = await openShell(t, `?episode=${episode.episode_id}&step=7`, (path) => {
    if (path.startsWith("/demo/api/sim/journal?")) return journal(path, sceneFixture().facts, []);
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json({ ledger: [receipt(episode)] });
    if (path === "/demo/api/sim/viewer") return new Response(sceneFixture().viewer());
    if (path.endsWith("/memory")) return Response.json({ household_id: "h_042", intents: [] });
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.endsWith("/cards")) return Response.json({ cards: [card, second] });
    if (path.endsWith(episode.episode_id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  const markup = shell.byId("phone-content").innerHTML;
  assert.match(markup, /판단은 맞았고[\s\S]*손님 오기 전 거실 청소[\s\S]*두 번째 준비[\s\S]*이 준비를 중지하셨어요[\s\S]*두 번째 할 일[\s\S]*실행 중에 끄셨어요/);
  assert.match(markup, /아이 안전 모드[^<]*그대로 쓰셨어요/);
});

test("the right area waits for verdicts and a fresh memory read before opening the record", async (t) => {
  const { episode, rationale, card } = birthday();
  const observation = rationale.observations[0];
  rationale.observations = [];
  let memory = { household_id: "h_042", intents: [] };
  const journal = stubJournal();
  const shell = await openShell(t, `?episode=${episode.episode_id}&step=7`, (path) => {
    if (path.startsWith("/demo/api/sim/journal?")) return journal(path, sceneFixture().facts, []);
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json({ ledger: [receipt(episode)] });
    if (path === "/demo/api/sim/viewer") return new Response(sceneFixture().viewer());
    if (path.endsWith("/memory")) return Response.json(memory);
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith(episode.episode_id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  const copy = shell.byId("phone-content");
  assert.match(copy.innerHTML, /파티가 끝나면 판단 확인이 와요/);
  assert.equal(shell.byId("reason").hidden, true);
  assert.match(shell.byId("stage-beat").textContent, /관찰 결과를 기다려요/);
  rationale.observations = [observation];
  memory = fixture("ep_9031", "memory");
  for (let i = 0; i < 4; i++) await shell.runTimer(800);
  assert.match(copy.innerHTML, /판단은 맞았고/);
  assert.match(copy.innerHTML, /다음에는 빼 둘 줄/);
  assert.equal(shell.byId("home").hidden, false);
  assert.equal(shell.byId("stage-steps").children[6].getAttribute("aria-current"), "step");
  const results = shell.byId("record-results").innerHTML;
  assert.equal((results.match(/class="record-task"/g) ?? []).length, card.lines.length);
  assert.match(results, /2027-04-14까지/);
  assert.match(results, /2700K로 바꾸셨어요[\s\S]*같은 의도의 다음 계획에서 이 설정 변경을 참고해요/);

  const stepper = shell.byId("stage-steps");
  const select = index => stepper.onclick({ target: { closest: () => stepper.children[index] } });
  for (const index of [0, 5, 2, 6, 4, 1, 3, 6, 5, 6]) {
    select(index);
    assert.equal(stepper.children[index].getAttribute("aria-current"), "step");
    assert.equal(shell.byId("reason").hidden, index >= 5);
    assert.equal(shell.byId("record-results").hidden || shell.byId("home").hidden, index !== 6);
    assert.ok(stepper.children.every(node => node.classList.contains("done")));
  }
});

test("the record lists every unchanged preparation and shows one next-plan note", async (t) => {
  const { episode, rationale } = birthday();
  const card = fixture("ep_9031", "card.final");
  const memory = fixture("ep_9031", "memory");
  for (const line of card.lines) line.state = "done";
  rationale.observations[0].task_feedback = card.lines.map(({ task_id }) => ({ task_id, user: "kept" }));
  memory.intents[0].off_lines = [];
  memory.intents[0].changed = [];
  const journal = stubJournal();
  const shell = await openShell(t, `?episode=${episode.episode_id}&step=7&replay=1`, (path) => {
    if (path.startsWith("/demo/api/sim/journal?")) return journal(path, sceneFixture().facts, []);
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json({ ledger: [receipt(episode)] });
    if (path === "/demo/api/sim/viewer") return new Response(sceneFixture().viewer());
    if (path.endsWith("/memory")) return Response.json(memory);
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.endsWith("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith(episode.episode_id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  const results = shell.byId("record-results");
  assert.equal(results.hidden, false);
  assert.match(results.innerHTML, /4개 실행 · 사용자 변경 없음/);
  assert.equal((results.innerHTML.match(/그대로 실행/g) ?? []).length, card.lines.length);
  assert.equal((results.innerHTML.match(/별도로 바꿀 설정은 없어요/g) ?? []).length, 1);
  assert.doesNotMatch(results.innerHTML, /class="record-feedback"/);
});

test("birthday evidence can be followed from a topper to the light and back", () => {
  const input = birthday();
  const events = fixture("ep_9031", "events").filter(({ source }) => source === "hub");
  const hubLedger = [
    { kind: "plan", plan_id: input.hubPlan.plan_id, at: input.hubPlan.sent_at },
    ...events.map(({ at, type }) => ({ kind: "event", at, event_type: type })),
  ];
  const observed = { power: true, color: { kelvin: 3000 } };
  const snapshot = { devices: [{ logical_id: "light_01", values: observed, available: true }] };
  const chain = buildChain({ ...input, hubLedger, snapshot });

  assert.equal(chain.devices.length, 9);
  for (const [id, room] of [["purifier_01", "living_room"], ["styler_01", "entrance"]]) {
    const device = chain.devices.find(({ logicalId }) => logicalId === id);
    assert.equal(device.room, room);
    assert.equal(device.chosen, false);
    assert.deepEqual(device.traces, []);
  }
  assert.deepEqual(chain.items.filter(({ unbundled }) => unbundled).map(({ id }) => id), input.rationale.unbundled);
  assert.deepEqual(chain.evidence.kbCounts, input.rationale.evidence.kb_counts);
  assert.deepEqual(chain.evidence.kbExamples, input.rationale.evidence.kb_examples);
  assert.deepEqual(chain.evidence.unusual, input.rationale.evidence.unusual_items);
  assert.equal(chain.evidence.calendar.find(({ id }) => id === chain.intent.calendarEvent).start, "14:00");
  assert.deepEqual(chain.slots.find(({ key }) => key === "event").basis, ["c1", "케이크 토퍼"]);
  assert.deepEqual(chain.slots.find(({ key }) => key === "guests").basis, ["고깔모자", "가구 유형"]);

  const topper = chain.items.find(({ id }) => id === "케이크 토퍼");
  const theme = chain.slots.find(({ key, basis }) => key === "theme" && basis.includes(topper.id));
  assert.equal(theme.value, "디즈니 공주");
  const intent = chain.intents.find(({ slotIds }) => slotIds.includes(theme.id));
  assert.equal(intent.id, "kid_birthday_party");
  const mood = chain.tasks.find(({ intentId, devices }) => intentId === intent.id && devices.includes("light_01"));
  assert.ok(chain.needs.some(({ text, taskIds }) => text === mood.need && taskIds.includes(mood.id)));
  assert.equal(mood.time.story, "손님이 오면");
  assert.equal(mood.values.find(({ device }) => device === "light_01").value.hue, 330);

  const light = chain.devices.find(({ logicalId }) => logicalId === "light_01");
  assert.equal(light.chosen, true);
  assert.deepEqual(light.state, observed);
  assert.deepEqual(light.traces, [mood.id]);
  assert.equal(chain.tasks.find(({ id }) => id === light.traces[0]).intentId, intent.id);
  assert.equal(chain.items.find(({ id }) => id === theme.basis[0]), topper);
  assert.equal(chain.devices.find(({ logicalId }) => logicalId === "fridge_01").chosen, false);
  assert.equal(chain.cards[0].lines[1].time.story, "토 13:30");
  assert.equal(chain.cards[0].lines[3].time.story, "토 14:00");
});

test("groceries retain the item notices with an empty preparation chain", () => {
  const episode = fixture("ep_9150", "episode");
  const rationale = fixture("ep_9150", "rationale");
  const plan = fixture("ep_9150", "plan.v1");
  const hubPlan = Object.fromEntries(plan.tasks.map(({ task_id, actions }) => [task_id, actions]));
  const hubLedger = [{ kind: "plan", plan_id: plan.plan_id, at: plan.sent_at }];
  const chain = buildChain({ episode, rationale, hubPlan, hubLedger });

  assert.equal(chain.intent, null);
  assert.deepEqual(chain.none, { reason: rationale.none_reason });
  assert.deepEqual(chain.slots, []);
  assert.deepEqual(chain.needs, []);
  assert.deepEqual(chain.tasks, []);
  assert.deepEqual(chain.item_tasks, episode.item_tasks);
  assert.ok(chain.items.every(({ unbundled }) => unbundled));
  assert.equal(chain.devices.length, 9);
  assert.ok(chain.devices.every(({ chosen, traces }) => !chosen && traces.length === 0));
  assert.equal(chain.cardReady, true);
});

test("house annotations use only the moment name alongside the Simulator values", () => {
  const input = birthday();
  const observed = { show_notice: input.rationale.item_tasks[0].text };
  const snapshot = { devices: [{ logical_id: "fridge_01", values: observed }] };
  const chain = buildChain({ ...input, snapshot, hubLedger: [receipt(input.episode)] });
  const focusDevices = ["fridge_01"];
  const { title } = wording.delivery;
  const house = houseDevicePresentation(chain, focusDevices, title);
  assert.deepEqual(house.get("fridge_01"), { focused: true, resting: true, moment: "택배 들여옴" });
  assert.deepEqual(chain.devices.find(({ logicalId }) => logicalId === "fridge_01").state, observed);
  for (const [device, { moment }] of house) {
    if (device !== "fridge_01") assert.equal(moment, "");
  }
  const chainScript = readFileSync(new URL("../ui/chain.js", import.meta.url), "utf8");
  const shellScript = readFileSync(new URL("../ui/demo.js", import.meta.url), "utf8");
  assert.doesNotMatch(chainScript, /traceLabel|←/);
  assert.match(shellScript, /annotation.textContent = moment/);
  assert.doesNotMatch(shellScript, /marker-trace/);
});

test("the grocery house rests all nine devices even with an observed item notice", () => {
  const episode = fixture("ep_9150", "episode");
  const rationale = fixture("ep_9150", "rationale");
  const hubPlan = fixture("ep_9150", "plan.v1");
  const snapshot = { devices: [{ logical_id: "fridge_01", values: { show_notice: rationale.item_tasks[0].text } }] };
  const house = houseDevicePresentation(buildChain({ episode, rationale, hubPlan, snapshot, hubLedger: [receipt(episode)] }));
  assert.equal(house.size, 9);
  for (const presentation of house.values()) {
    assert.deepEqual(presentation, { focused: false, resting: true, moment: "" });
  }
});

const HOUSE_SCREENS = [[1920, 1080], [1600, 1000], [1440, 900]];

function assertNoLabelOverlap(labels, width, height, scale = 1) {
  const pixels = (position) => Math.round(position * scale);
  for (const [index, label] of labels.entries()) {
    assert.ok(label.left >= 8 && label.right <= width - 8, label.id);
    assert.ok(label.top >= 46 && label.top + label.height <= height - 44, label.id);
    for (const other of labels.slice(index + 1)) {
      assert.ok(pixels(label.right) <= pixels(other.left) || pixels(other.right) <= pixels(label.left) ||
        pixels(label.top + label.height) <= pixels(other.top) || pixels(other.top + other.height) <= pixels(label.top),
      `${label.id} overlaps ${other.id}`);
    }
  }
}

test("focused demo labels reserve space and colliding resting tags drop at all three screen sizes", () => {
  // Exercise the collision rules with several oversized, overlapping labels.
  const width = 1256, height = 653;
  const markers = [
    { id: "display_01", focused: true, x: 410, y: 300, width: 570, height: 58 },
    { id: "light_01", focused: true, x: 530, y: 300, width: 570, height: 58 },
    { id: "cleaner_01", x: 290, y: 291, width: 65, height: 17 },
    { id: "fridge_01", required: true, x: 1100, y: 600, width: 164, height: 32 },
    { id: "cooktop_01", required: true, x: 880, y: 580, width: 124, height: 32 },
    { id: "plug_kettle", x: 887, y: 573, width: 82, height: 17 },
    { id: "oven_01", required: true, x: 1000, y: 374, width: 152, height: 32 },
  ];
  const labels = layoutHouseLabels(markers, width, height);
  assert.deepEqual(labels.map(({ id }) => id), ["display_01", "light_01", "oven_01", "cooktop_01", "fridge_01"]);
  for (const [screenWidth, screenHeight] of HOUSE_SCREENS) {
    assertNoLabelOverlap(labels, width, height, Math.min(screenWidth / 1920, screenHeight / 1080));
  }
});

test("mood-line labels leave the TV, pendant and lit floor clear in the living-room view", () => {
  const width = 1040, height = 630;
  const input = sceneFixture();
  const chain = buildChain({ ...input, hubLedger: input.ledger });
  const mood = buildMoments({ ...input, chain, wording }).find(({ id }) => id === "line:t_mood#3");
  const { eye, aim, zoom } = HOUSE_ROOM_VIEWS.living_room;
  const camera = new OrthographicCamera();
  orientHouseCamera(camera, new Vector3(...eye), new Vector3(...aim), zoom, width / height);
  const { anchors, ...clearance } = projectHouseLabels(camera, width, height);
  // Label dimensions in the demo's fixed stage before scaling to the viewport.
  const sizes = {
    entrance: [133, 28], display_01: [300, 54], light_01: [300, 54], cleaner_01: [112, 28],
    cooktop_01: [92, 28], oven_01: [208, 27], fridge_01: [208, 28], plug_kettle: [137, 28],
    purifier_01: [77, 17], styler_01: [57, 17],
  };
  const markers = Object.entries(sizes).map(([id, [width, height]]) => ({
    id, ...anchors[id], width, height, focused: mood.focusDevices.includes(id),
    required: !["purifier_01", "styler_01"].includes(id),
  }));
  const labels = layoutHouseLabels(markers, width, height, clearance);
  for (const marker of markers.filter(({ required }) => required)) {
    assert.ok(labels.some(({ id }) => id === marker.id), `${marker.id} was not placed`);
  }
  for (const [screenWidth, screenHeight] of [[1920, 1080], [1440, 900]]) {
    const scale = Math.min(screenWidth / 1920, screenHeight / 1080);
    const px = (position) => Math.round(position * scale);
    assertNoLabelOverlap(labels, width, height, scale);
    for (const label of labels) {
      for (const [name, region] of Object.entries(clearance)) {
        assert.ok(px(label.right) <= px(region.left) || px(region.right) <= px(label.left) ||
          px(label.bottom) <= px(region.top) || px(region.bottom) <= px(label.top),
        `${label.id} overlaps the ${name} at ${screenWidth}×${screenHeight}`);
      }
    }
  }
});

test("the rebased card preserves its supplied times and story-time labels", () => {
  const input = birthday();
  const card = structuredClone(input.card);
  card.starts_at = "2026-11-20T11:42:11+09:00";
  card.lines[0].when.time = "2026-11-20T11:39:11+09:00";
  card.lines[1].when.time = "2026-11-20T11:41:11+09:00";
  const scheduled = card.lines[0].when.time;
  const storyTime = {
    timing: {
      before_start_default_min: { normal: 90, demo: 3 },
      guest_window_before_min: { normal: 30, demo: 1 },
      end_fallback_min: { normal: 180, demo: 10 },
    },
    guestWindows: { "t_mood#3": { to: "2026-11-20T11:42:41+09:00" } },
  };
  const hubLedger = [
    receipt(input.episode),
    { kind: "event", event_type: "guest_arrived", at: "2026-11-20T11:41:41+09:00" },
  ];
  const chain = buildChain({ ...input, card: [card], hubLedger, storyTime });

  assert.equal(chain.cards[0].lines[0].time.story, "토 12:30");
  assert.equal(chain.tasks[0].time.derivation, "토 14:00 일정 → 90분 전 → 토 12:30");
  assert.equal(chain.cards[0].lines[0].when.time, scheduled);
  assert.equal(chain.cards[0].lines[1].time.story, "토 13:30");
});

test("the plan receipt uses only this episode and the selected story clock", () => {
  const birthdayOrder = birthday();
  const groceries = {
    episode: fixture("ep_9150", "episode"),
    rationale: fixture("ep_9150", "rationale"),
    hubPlan: fixture("ep_9150", "plan.v1"),
  };
  const storyTime = {
    timing: {
      before_start_default_min: { normal: 90, demo: 3 },
      guest_window_before_min: { normal: 30, demo: 1 },
      end_fallback_min: { normal: 180, demo: 10 },
    },

  };
  const shared = "2026-11-20T11:41:00+09:00";
  const received = "2026-11-20T11:41:31+09:00";
  const delivered = "2026-11-20T11:41:41+09:00";
  const packageEvent = "package.brought_in";
  for (const [input, episodeId, expectedPlan] of [
    [birthdayOrder, "ep_9031", "토 13:59 · 계획 받음"],
    [groceries, "ep_91502", "금 11:41 · 계획 받음"],
  ]) {
    const episode = { ...input.episode, episode_id: episodeId, shared_at: shared };
    const card = input.card && {
      ...input.card, starts_at: "2026-11-20T11:42:11+09:00",
      lines: input.card.lines.map((line, index) => index < 2 ? {
        ...line, when: { ...line.when, time: index === 0 ? "2026-11-20T11:39:11+09:00" : "2026-11-20T11:41:11+09:00" },
      } : line),
    };
    const hubLedger = [
      { kind: "plan", plan_id: episodeId, plan_version: 1, at: received },
      ...(card ? [{ kind: "plan", plan_id: episodeId, plan_version: 2, at: received }] : []),
      { kind: "event", event_type: packageEvent, at: delivered },
      { kind: "plan", plan_id: episodeId, plan_version: card ? 3 : 2, at: delivered, timing: { event: packageEvent } },
      { kind: "run", device: "fridge_01", at: delivered, timing: { plan_id: episodeId, event: packageEvent } },
    ];
    const chain = buildChain({ ...input, episode, card, hubLedger, storyTime });
    assert.equal(chain.receipt.at, received);
    assert.equal(chain.receiptStory, expectedPlan);
    const unknownOrderTime = buildChain({ ...input, episode: { ...episode, shared_at: undefined }, card, hubLedger, storyTime });
    assert.equal(unknownOrderTime.ready.hub, false);
    assert.equal(unknownOrderTime.receiptStory, "");
  }
});

test("pending judgment, cardless intents and missing Hub plans preserve distinct evidence", () => {
  const { episode, rationale } = birthday();
  const pending = buildChain({ episode });
  assert.equal(pending.none, undefined);
  assert.equal(pending.hasRationale, false);
  assert.deepEqual(pending.item_tasks, episode.item_tasks);

  const first = rationale.intents[0];
  const judgment = { ...rationale, intents: [first, { ...first, card_id: null }] };
  const chain = buildChain({ episode, rationale: judgment });
  assert.equal(chain.intents.length, 2);
  assert.equal(new Set(chain.slots.map(({ id }) => id)).size, 8);
  assert.ok(chain.tasks.every(({ intentId, values }) => intentId === chain.intent.id && values.length === 0));
  assert.equal(chain.cardReady, false);
});

test("each reason stage waits for its result", () => {
  const { episode, rationale, card, hubPlan } = birthday();
  const { tasks, item_tasks, intents, ...evidence } = rationale;
  const staged = { ...episode, status: "reading", card_ids: [], item_tasks: [] };
  const ready = (input) => Object.entries(buildChain(input).ready).filter(([, value]) => value).map(([id]) => id);
  assert.deepEqual(ready({ episode: { ...staged, status: "received", items: [] } }), []);
  assert.deepEqual(ready({ episode: staged }), ["extract"]);

  const context = { episode: staged, rationale: { ...evidence, intents: [], tasks: [], item_tasks: [], unbundled: [] } };
  assert.deepEqual(ready(context), ["extract", "context"]);
  assert.equal(buildChain(context).none, undefined);
  const intent = { ...context, rationale: { ...context.rationale, intents } };
  assert.deepEqual(ready(intent), ["extract", "context", "intent"]);

  const judged = { ...staged, status: "judged", item_tasks };
  const planned = { episode: judged, rationale: { ...rationale, tasks } };
  assert.deepEqual(ready(planned), ["extract", "context", "intent", "tasks"]);
  const notified = { ...planned, episode: { ...judged, status: "notified", card_ids: episode.card_ids }, card };
  assert.deepEqual(ready({ ...notified, hubPlan }), ["extract", "context", "intent", "tasks", "plan"]);
  const hubLedger = [{ kind: "plan", plan_id: "ep_9150", at: hubPlan.sent_at }];
  assert.deepEqual(ready({ ...notified, hubLedger }), ["extract", "context", "intent", "tasks", "plan"]);
  hubLedger.push({ kind: "plan", plan_id: episode.episode_id, at: hubPlan.sent_at });
  assert.deepEqual(ready({ ...notified, hubLedger }), ["extract", "context", "intent", "tasks", "plan", "hub"]);
});

test("a recorded no-intent result and a judgment with no tasks can advance", () => {
  const episode = fixture("ep_9150", "episode");
  const rationale = fixture("ep_9150", "rationale");
  const { item_tasks } = rationale;
  const intent = buildChain({
    episode: { ...episode, status: "reading", item_tasks: [] },
    rationale: { ...rationale, item_tasks: [] },
  });
  assert.equal(intent.ready.intent, true);
  assert.equal(intent.ready.tasks, false);
  assert.equal(intent.ready.plan, false);

  const noTasks = buildChain({ episode: { ...episode, item_tasks: [] }, rationale: { ...rationale, item_tasks: [] } });
  assert.equal(noTasks.ready.tasks, true);
  assert.equal(noTasks.ready.plan, true);
  assert.equal(noTasks.ready.hub, false);

  const groceries = buildChain({ episode, rationale });
  assert.equal(groceries.ready.tasks, true);
  assert.equal(groceries.ready.plan, false);
  assert.deepEqual(groceries.item_tasks, item_tasks);
  const hubLedger = [{ kind: "plan", plan_id: episode.episode_id, at: episode.shared_at }];
  const received = buildChain({ episode, rationale, hubLedger });
  assert.equal(received.ready.plan, true);
  assert.equal(received.ready.hub, true);
});

test("a house link waits for this run's receipt and for Simulator observations", async (t) => {
  const { episode, rationale, card, hubPlan } = birthday();
  let received = false;
  let simulatorUp = false;
  let houseReads = 0;
  const shell = await openShell(t, `?episode=${episode.episode_id}&page=house&auto=0`, (path) => {
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json({ ledger: [
      receipt(episode, new Date(Date.parse(episode.shared_at) - 1000).toISOString()),
      ...(received ? [receipt(episode, hubPlan.sent_at)] : []),
    ] });
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith(episode.episode_id)) return Response.json(episode);
    if (path.startsWith("/demo/api/sim/")) {
      ++houseReads;
      if (!simulatorUp) return new Response(null, { status: 502 });
      return path.endsWith("/snapshot") ? Response.json({ devices: [] })
        : new Response('<div id="viewer-markers"></div>');
    }
    return new Response(null, { status: 404 });
  });
  const ready = () => shell.byId("stage-steps").children[5].classList.contains("done");
  assert.equal(ready(), false);
  assert.equal(shell.byId("home").hidden, true);
  assert.equal(houseReads, 0);
  received = true;
  await shell.runTimer(800);
  assert.equal(ready(), true);
  assert.equal(shell.byId("home").hidden, false);
  assert.equal(shell.byId("house-waiting").hidden, false);
  assert.equal(shell.byId("view").getAttribute("data-observed"), undefined);
  simulatorUp = true;
  await shell.runTimer(800);
  assert.equal(shell.byId("house-waiting").hidden, true);
  assert.equal(shell.byId("view").getAttribute("data-observed"), "");
});

for (const choice of ["plan", "house"]) {
  test(`the presenter choice ${choice} controls the path independently of intent`, async (t) => {
    const { episode, rationale, card } = birthday();
    if (choice === "house") rationale.intents[0].intent_id = "other_intent";
    const shell = await openShell(t, "?auto=0", (path) => {
      if (path === "/demo/api/config") return Response.json({ server: true, hub: true, fixture: true, household_id: "h_042" });
      if (path === "/demo/api/order") return Response.json({ episode_id: episode.episode_id, status: "received" });
      if (path === "/demo/api/hub") return Response.json({ ledger: [receipt(episode)] });
      if (path.endsWith("/rationale")) return Response.json(rationale);
      if (path.includes("/cards")) return Response.json({ cards: [card] });
      if (path.endsWith(episode.episode_id)) return Response.json(episode);
      return new Response(null, { status: 404 });
    });
    const control = shell.byId("demo-path");
    assert.equal(control.value, "house");
    control.onchange({ target: { value: choice } });
    await shell.byId("sample").onclick();
    await shell.runTimer(800);
    for (let i = 0; i < 8; ++i) shell.byId("next").onclick();
    shell.byId("card-notification").onclick();
    await settle();
    assert.equal(shell.byId("reason-layout").dataset.stage, "plan");
    assert.deepEqual([...shell.recordingPaths.values()], [choice]);
    assert.equal(shell.byId("phone-map").disabled, choice === "plan");
    shell.pageButtons[1].onclick();
    assert.equal(shell.byId("home").hidden, choice === "plan");
  });
}

test("source text and default icon show before tags independently swap into judgment and plan", async (t) => {
  const { episode, rationale, card } = birthday();
  const result = Promise.withResolvers();
  const task = rationale.tasks[1];
  const intent = rationale.intents[0];
  const tags = [
    { kind: "line", ref: task.task_id, text: task.line, tag: {
      short: "아이 안전 모드", action: "safety_lock", devices: ["cooktop_01"],
    } },
    { kind: "slot", ref: "theme", text: intent.situation.theme, tag: {
      highlights: [intent.situation.theme], palette: "princess_pink",
    } },
    { kind: "intent", ref: intent.intent_id, text: intent.intent_text, tag: { highlights: ["아이 생일 파티"] } },
  ];
  const shell = await openShell(t, `?episode=${episode.episode_id}&step=3&auto=0`, (path, options) => {
    if (path === "/demo/api/config") return Response.json({ server: true, tagger: true, household_id: "h_042" });
    if (path === "/demo/tags?episode=ep_9031") {
      assert.match(options.headers["X-SPIRA-Demo-Run"], /^[0-9a-f]{32}$/);
      return result.promise;
    }
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith(episode.episode_id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  });
  const intentMarkup = () => shell.byId("judgment-intent").innerHTML;
  const markup = () => shell.byId("stage-copy").innerHTML;
  const next = shell.byId("next");
  next.onclick();
  assert.match(intentMarkup(), new RegExp(intent.intent_text));
  assert.doesNotMatch(intentMarkup(), /tag-highlight/);
  next.onclick();
  assert.ok(markup().includes(task.line));
  assert.match(markup(), /data-action="other"/);
  assert.match(markup(), /스마트 플러그/);
  result.resolve(Response.json({ ready: true, tags }));
  await settle();
  assert.match(markup(), /data-action="safety_lock"/);
  assert.ok(markup().includes(`title="${task.line}"`));
  assert.match(markup(), />아이 안전 모드<\/span>/);
  assert.doesNotMatch(markup(), /스마트 플러그|princess_pink/);
  shell.byId("previous").onclick();
  assert.match(intentMarkup(), /<strong class="tag-highlight">아이 생일 파티<\/strong>/);
  assert.match(shell.byId("judgment-slots").innerHTML, /<strong class="tag-highlight">디즈니 공주<\/strong>/);
  next.onclick();
  shell.byId("card-notification").onclick();
  assert.equal(shell.byId("reason-layout").dataset.stage, "plan");
  assert.match(markup(), /data-action="safety_lock"/);
  assert.doesNotMatch(markup(), /스마트 플러그/);
});


test("item icons and storage come from the prepared type table", async () => {
  const { quantityCards } = await import("../ui/judgment-view.js");
  const items = [
    { id: "딸기", name: "알 수 없는 물건", sourceId: "known" },
    { id: "새 품목", name: "설향 딸기", sourceId: "unknown" },
  ];
  const markup = quantityCards(items, itemTypes);
  assert.match(markup, /data-item="known"[^>]*>\s*<span[^>]*data-icon="strawberry"/);
  assert.match(markup, /data-item="unknown"[^>]*>\s*<span[^>]*data-icon="generic"/);
  assert.equal(itemTypes["딸기"].storage, "냉장");
  assert.equal(itemTypes.generic.storage, "미확인");
});

test("previous and next restore the cleaning run and the initial house at the end", async t => {
  const { episode, rationale, card, hub, viewer, devices, facts, relations } = sceneFixture();
  for (const relation of Object.values(relations)) relation.observed = [];
  const clean = relations["t_clean#1"];
  const cleaner = "cleaner_01";
  const start = clean.trigger.time;
  const end = facts.find(({ event }) => event === "event_end");
  const completed = new Date(Date.parse(start) + 60000).toISOString();
  clean.operations = [{ device: cleaner, operation: "clean-run" }];
  clean.observed = [{ device: cleaner, cmd: "clean", at: start, values: { job_status: "running" } }];
  const changes = [
    { sequence: 1, at: start, device: cleaner, operation: "clean-run", values: { job_status: "running" } },
    { sequence: 2, at: completed, device: cleaner, operation: "clean-run", values: { job_status: "completed" } },
    { sequence: 3, ...end },
  ];
  const reading = { id: cleaner, type: "cleaner", name: "로봇청소기", scene_zone: "living_room",
    room_label: "거실", observation: "current", values: { job_status: "idle" }, content: "대기" };
  const baseline = { devices: [reading], entrance: [], guests: null, has_entrance: true };
  const steps = [
    ...changes.slice(0, 2).map(({ sequence, at, values }) => ({
      sequence, at, device: { ...reading, changed: true, values, content: values.job_status },
    })),
    { sequence: 3, at: end.at, entrance: { order: 3, signal: "empty", label: "손님 나감" }, guests: null },
  ];
  const writes = [];
  const shell = await openShell(t, `?episode=${episode.episode_id}&page=house&auto=0`, (path, options) => {
    if (options?.method === "POST" && path.startsWith("/demo/api/home/")) writes.push(path);
    if (path === "/demo/api/config") return Response.json({ server: true, hub: true, household_id: "h_042" });
    if (path === "/demo/api/hub") return Response.json(hub);
    if (path === "/demo/api/sim/viewer") return new Response(viewer([end]).replace(
      'id="viewer-markers"', 'id="viewer-markers" data-world-epoch="test" data-world-revision="3"'));
    if (path === "/demo/api/sim/snapshot") return Response.json({ devices });
    if (path.startsWith("/demo/api/sim/journal?")) return Response.json({
      world_epoch: "test", world_revision: 3, changes,
    });
    if (path.startsWith("/demo/api/sim/replay?")) return Response.json({ baseline, steps });
    if (path.endsWith("/trace")) return Response.json({ episode_id: episode.episode_id, started_at: episode.shared_at, finished: true,
      stages: ["s1", "s2", "s3", "s4", "s5"].map(name => ({ name, state: "done", done_s: 42 })) });
    if (path.endsWith("/rationale")) return Response.json(rationale);
    if (path.includes("/cards")) return Response.json({ cards: [card] });
    if (path.endsWith(episode.episode_id)) return Response.json(episode);
    return new Response(null, { status: 404 });
  }, true);
  const current = () => shell.byId("timeline").innerHTML.match(/aria-current="step"[^>]*>[\s\S]*?<\/button>/)?.[0];
  const lastDevice = () => shell.worldMarkers.at(-1).children.find(node => node.dataset.device === cleaner);
  const job = () => JSON.parse(lastDevice().dataset.values).job_status;
  const next = shell.byId("next-cue");
  await settle();
  assert.match(current(), /계획 받음/);
  assert.equal(job(), "idle");
  const projectedEpoch = shell.worldMarkers.at(-1).dataset.worldEpoch;
  const initialRevision = Number(shell.worldMarkers.at(-1).dataset.worldRevision);
  shell.byId("next").onclick();
  assert.match(current(), /거실 청소/);
  assert.equal(job(), "running");
  await next.onclick();
  assert.match(current(), /일정 종료/);
  assert.equal(job(), "idle");
  assert.equal(lastDevice().dataset.changeOrder, undefined);
  shell.byId("previous").onclick();
  assert.match(current(), /거실 청소/);
  assert.equal(job(), "running");
  assert.equal(shell.worldMarkers.at(-1).dataset.worldEpoch, projectedEpoch);
  assert.ok(Number(shell.worldMarkers.at(-1).dataset.worldRevision) > initialRevision);
  assert.deepEqual(writes, []);
});

test("the house leaves out World facts from before this plan and waits for no event without a card", () => {
  const { chain, relations, actions } = birthdayCues();
  const before = new Date(Date.parse(chain.receipt.at) - 3600000).toISOString();
  const facts = [{ event: "guest_arrived", at: before }, { event: "event_end", at: before }];
  // The phone's own clock may put the share far before the story clock.
  const moments = buildMoments({ chain, wording, relations, actions, facts, since: "2020-01-01T00:00:00Z" });
  assert.equal(moments.some(({ id }) => id.startsWith("event:")), false);
  const cardless = buildMoments({ chain: { ...chain, cards: [] }, wording, facts });
  assert.equal(cardless.some(({ id }) => id === "waiting:event_end"), false);
});


test("timeline cells stay the same from the plan to the guests and a person's control", async () => {
  const { timelineCells } = await import("../ui/house-timeline.js");
  const keys = (moments) => { const cells = timelineCells(moments); return cells.map(({ head }) => cells.keyOf(head)); };
  const before = [{ id: "plan", kind: "plan" }, { id: "waiting:package.brought_in", kind: "delivery" },
    { id: "line:t_clean#1", kind: "line" }, { id: "waiting:guest_arrived", kind: "guests" },
    { id: "waiting:event_end", kind: "end" }];
  const after = [{ id: "plan", kind: "plan" }, { id: "event:package.brought_in:1", kind: "delivery" },
    { id: "line:t_clean#1", kind: "line" }, { id: "person:cleaner_01:2", kind: "person" },
    { id: "event:guest_arrived:3", kind: "guests" }, { id: "line:t_mood#3", kind: "line", follows: "event:guest_arrived:3" },
    { id: "event:event_end:4", kind: "end" }];
  assert.deepEqual(keys(after), keys(before));
  const cells = timelineCells(after);
  assert.deepEqual(cells[2].people, [3]);
  assert.deepEqual(cells[3].members, [4, 5]);
});

test("the parcel comes in a day after the plan, or a minute before the first timed task", async () => {
  const { deliveryTarget } = await import("../ui/presenter-cues.js");
  const chain = { receipt: { at: "2026-12-02T13:37:00+09:00" } };
  const at = (iso) => Date.parse(iso);
  const timed = (iso) => ({ at: iso, lines: [{ when: { time: iso } }] });
  assert.equal(deliveryTarget(chain, [timed("2026-12-04T13:00:00+09:00")]), at("2026-12-03T13:37:00+09:00"));
  assert.equal(deliveryTarget(chain, [timed("2026-12-03T10:00:00+09:00")]), at("2026-12-03T09:59:00+09:00"));
  assert.equal(deliveryTarget(chain, [{ at: "2026-12-02T14:00:00+09:00", lines: [{ when: { event: "guest_arrived" } }] }]),
    at("2026-12-03T13:37:00+09:00"));
  assert.equal(deliveryTarget({ receipt: {} }, []), undefined);
});
