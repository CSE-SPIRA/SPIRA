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
  const desired = { id: "speaker_01", revision: "r1", uri, volume: 0 };
  await player.apply(desired);
  assert.deepEqual(shown, ["speaker_01", { title: "재생 중: 노래 · 가수", image: "https://example.test/cover" }]);
  await player.apply({ ...desired, volume: 100 });
  await player.apply({ ...desired, revision: "r2", uri: null, volume: 100 });
  assert.deepEqual(shown, [undefined, undefined]);
  await player.apply({ ...desired, revision: "r3", volume: 100 });
  assert.deepEqual(calls, [["volume", 0], ["start", "r1"], ["volume", 1], ["pause"], ["start", "r3"]]);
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
  const button = { addEventListener: (event, listener) => events.set(event, listener) };
  const status = {};
  await connectSpotify(button, status, () => {});
  events.get("click")();
  assert.deepEqual(calls, ["connect", "activate", "popup"]);
  events.get("message")({ origin, source: popup, data: "spira-spotify-ready" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["connect", "activate", "popup", "authorized"]);
  assert.equal(button.disabled, true);
});
