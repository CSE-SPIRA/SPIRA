import assert from "node:assert/strict";
import test from "node:test";
import { connectSpotify, SpeakerPlayback } from "../spira_simulator/ui/spotify.js";

test("Spotify maps 0–100 to SDK volume, starts once, and pauses on off", async () => {
  const calls = [];
  const uri = "spotify:track:track1";
  const sdk = {
    setVolume: async volume => calls.push(["volume", volume]),
    pause: async () => calls.push(["pause"]),
    getCurrentState: async () => null,
  };
  const player = new SpeakerPlayback(sdk, async revision => calls.push(["start", revision]));
  const desired = { id: "speaker_01", revision: "r1", uri, name: "선택한 노래", volume: 0 };
  await player.apply(desired);
  await player.apply({ ...desired, volume: 100 });
  await player.apply({ ...desired, revision: "r2", uri: null, volume: 100 });
  await player.apply({ ...desired, revision: "r3", volume: 100 });
  assert.deepEqual(calls, [["volume", 0], ["start", "r1"], ["volume", 1], ["pause"], ["start", "r3"]]);
});

test("Spotify reports only track changes, pause, and resume for the active revision", async t => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (path, options) => {
    assert.equal(path, "/sim/spotify/now-playing");
    assert.equal(options.method, "POST");
    requests.push(JSON.parse(options.body));
    return new Response(null, { status: 204 });
  });
  const small = "https://i.scdn.co/image/track-64";
  const dimensions = new Map([
    [small, [64, 64]],
    ["https://i.scdn.co/image/track-tiny", [64, 63]],
  ]);
  const originalImage = Object.getOwnPropertyDescriptor(globalThis, "Image");
  Object.defineProperty(globalThis, "Image", { configurable: true, value: class {
    async decode() {
      [this.naturalWidth, this.naturalHeight] = dimensions.get(this.src);
    }
  } });
  t.after(() => originalImage ? Object.defineProperty(globalThis, "Image", originalImage) : delete globalThis.Image);
  const uri = "spotify:playlist:demo";
  const desired = { revision: "r1", uri, volume: 40 };
  const track = {
    uri: "spotify:track:first", name: "첫 곡", artists: [{ name: "지아" }, { name: "친구들" }],
    album: { name: "앨범 제목", images: [
      { url: "https://i.scdn.co/image/track-300", width: 300, height: 300 },
      { url: "http://i.scdn.co/image/insecure", width: 64, height: 64 },
      { url: "https://i.scdn.co.example.test/image/external", width: 64, height: 64 },
      { url: "https://i.scdn.co/image/track-tiny" },
      { url: small },
    ] },
  };
  const state = {
    context: { uri }, paused: false, position: 0, track_window: { current_track: track },
  };
  const player = new SpeakerPlayback({ setVolume: async () => {}, getCurrentState: async () => null }, async () => {});
  await player.observe(state);
  await player.apply(desired);
  await player.observe({ ...state, context: { uri: "spotify:playlist:previous" } });
  assert.deepEqual(requests, []);

  await player.observe(state);
  await player.observe({ ...state, position: 3200 });
  await player.observe({ ...state, track_window: { current_track: {
    ...track, album: { images: [...track.album.images].reverse() },
  } } });
  const first = { name: "첫 곡", artists: "지아, 친구들", cover_url: small };
  assert.deepEqual(requests, [{ revision: "r1", track: first }]);

  const nextState = { ...state, track_window: { current_track: {
    uri: "spotify:track:next", name: "둘째 곡", artists: [{ name: "지아" }], album: { images: [] },
  } } };
  await player.observe(nextState);
  await player.observe({ ...nextState, paused: true });
  await player.observe(null);
  await player.observe(nextState);
  await player.apply({ ...desired, revision: "r2" });
  await player.observe(nextState);
  const next = { name: "둘째 곡", artists: "지아", cover_url: null };
  assert.deepEqual(requests, [
    { revision: "r1", track: first },
    { revision: "r1", track: next },
    { revision: "r1", track: null },
    { revision: "r1", track: next },
    { revision: "r2", track: next },
  ]);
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
  await connectSpotify(button);
  assert.equal(button.dataset.state, "idle");
  assert.equal(typeof events.get("player_state_changed"), "function");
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
