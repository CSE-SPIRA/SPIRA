import assert from "node:assert/strict";
import test from "node:test";
import { connectSpotify, SpeakerPlayback } from "../spira_simulator/ui/spotify.js";

test("Spotify maps 0–100 to SDK volume, starts once, and pauses on off", async () => {
  const calls = [];
  const uri = "spotify:track:track1";
  const track = { uri, name: "노래", artists: [{ name: "가수" }], album: { images: [{ url: "https://example.test/cover" }] } };
  const sdk = {
    setVolume: async volume => calls.push(["volume", volume]),
    pause: async () => calls.push(["pause"]),
    getCurrentState: async () => ({ paused: false, track_window: { current_track: track } }),
  };
  let shown;
  const player = new SpeakerPlayback(sdk, async revision => calls.push(["start", revision]), (id, info) => { shown = [id, info]; });
  const desired = { id: "speaker_01", revision: "r1", uri, name: "선택한 노래", volume: 0 };
  await player.apply(desired);
  assert.deepEqual(shown, ["speaker_01", { title: "재생 중: 선택한 노래 · 가수", image: "https://example.test/cover" }]);
  await player.apply({ ...desired, volume: 100 });
  await player.apply({ ...desired, revision: "r2", uri: null, volume: 100 });
  assert.deepEqual(shown, [undefined, undefined]);
  await player.apply({ ...desired, revision: "r3", volume: 100 });
  assert.deepEqual(calls, [["volume", 0], ["start", "r1"], ["volume", 1], ["pause"], ["start", "r3"]]);
});

test("Spotify shows the selected playlist name alongside the confirmed track", async () => {
  const uri = "spotify:playlist:playlist1";
  const track = { uri: "spotify:track:song1", name: "손뼉을 쳐요", artists: [{ name: "가수" }] };
  const state = { paused: false, context: { uri }, track_window: { current_track: track } };
  const sdk = { setVolume: async () => {}, getCurrentState: async () => state };
  let shown;
  const player = new SpeakerPlayback(sdk, async () => {}, (id, info) => { shown = [id, info]; });

  await player.apply({ id: "speaker_01", revision: "r1", uri, name: "신나는 동요 모음", volume: 40 });
  assert.deepEqual(shown, ["speaker_01", { title: "재생 중: 신나는 동요 모음 · 손뼉을 쳐요 · 가수", image: undefined }]);
  player.updateTrack({ ...state, context: { uri: "spotify:playlist:other" } });
  assert.deepEqual(shown, [undefined, undefined]);
});

test("the OAuth click activates the SDK before opening Spotify", async t => {
  const calls = [];
  const events = new Map();
  const popup = {};
  const origin = "http://127.0.0.1:8730";
  const fakeWindow = {
    Spotify: {
      Player: class {
        constructor(options) { this.options = options; }
        addListener(event, listener) { events.set(event, listener); }
        async connect() {
          calls.push("connect");
          this.options.getOAuthToken(() => {
            calls.push("authorized");
            events.get("ready")({ device_id: "spira-sdk" });
          });
          return true;
        }
        async activateElement() { calls.push("activate"); }
      },
    },
    open(path) {
      assert.equal(path, "/sim/spotify/connect");
      calls.push("popup");
      return popup;
    },
    addEventListener(event, listener) { events.set(event, listener); },
  };
  for (const [key, value] of Object.entries({
    window: fakeWindow,
    location: { origin },
    document: {
      createElement: () => ({}),
      head: { append: () => fakeWindow.onSpotifyWebPlaybackSDKReady() },
    },
    fetch: async path => ({
      ok: true, status: 200,
      json: async () => path.endsWith("/token") ? { access_token: "test-access" } : { connected: false, volume: 40 },
    }),
    setTimeout: () => {},
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
  }
  const attributes = new Map([["aria-label", "Spotify 스피커 켜기"]]);
  const button = {
    dataset: {},
    addEventListener: (event, listener) => events.set(event, listener),
    getAttribute: name => attributes.get(name),
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: name => attributes.delete(name),
  };
  await connectSpotify(button, () => {});
  assert.equal(button.dataset.state, "idle");
  events.get("click")();
  assert.deepEqual(calls, ["connect", "activate", "popup"]);
  events.get("message")({ origin, source: popup, data: "spira-spotify-ready" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["connect", "activate", "popup", "authorized"]);
  assert.equal(button.dataset.state, "connected");
  assert.equal(button.getAttribute("aria-disabled"), "true");
  events.get("click")();
  assert.equal(calls.at(-1), "authorized");

  events.get("autoplay_failed")();
  assert.equal(button.dataset.state, "attention");
  assert.equal(button.title, "Spotify 스피커를 눌러 재생을 시작해 주세요.");
  assert.equal(button.getAttribute("aria-description"), button.title);
  events.get("click")();
  assert.equal(calls.at(-1), "activate");
  assert.equal(button.dataset.state, "connected");
  events.get("not_ready")();
  assert.equal(button.dataset.state, "idle");
  assert.equal(button.getAttribute("aria-description"), undefined);
});
