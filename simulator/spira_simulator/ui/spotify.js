const ROOT = "/sim/spotify";

async function request(path, data) {
  const options = { signal: AbortSignal.timeout(8000) };
  if (data !== undefined) Object.assign(options, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  });
  if (path === "/now-playing") options.keepalive = true;
  const response = await fetch(ROOT + path, options);
  if (!response.ok) throw new Error("Spotify unavailable");
  if (response.status !== 204) return response.json();
}

async function coverCandidate(image) {
  let address;
  try {
    address = new URL(image?.url);
  } catch {
    return;
  }
  if (address.protocol !== "https:" || address.host !== "i.scdn.co" ||
      address.username || address.password) return;
  let { width, height } = image;
  if (width == null || height == null) {
    // The Web Playback SDK can provide image URLs without their dimensions.
    const cover = new Image();
    cover.referrerPolicy = "no-referrer";
    cover.src = address.href;
    try {
      await cover.decode();
    } catch {
      return;
    }
    width = cover.naturalWidth;
    height = cover.naturalHeight;
  }
  if (Number.isInteger(width) && Number.isInteger(height) && Math.min(width, height) >= 64) {
    return { url: address.href, area: width * height };
  }
}

async function albumCover(images) {
  const covers = (await Promise.all(images.map(coverCandidate))).filter(Boolean);
  covers.sort((a, b) => {
    if (a.area !== b.area) return a.area - b.area;
    if (a.url === b.url) return 0;
    return a.url < b.url ? -1 : 1;
  });
  return covers[0]?.url ?? null;
}

export class SpeakerPlayback {
  constructor(player, start, report = data => request("/now-playing", data)) {
    this.player = player;
    this.start = start;
    this.report = report;
    this.reporting = Promise.resolve();
    this.stateVersion = 0;
  }

  async observe(state) {
    if (this.starting && state) return;
    this.stateVersion += 1;
    if (!this.active) return;
    const { revision, uri } = this.active;
    const track = state?.paused ? undefined : state?.track_window?.current_track;
    const name = track?.type && track.type !== "track" ? "" : track?.name?.trim();
    const sameRevision = this.observation?.revision === revision;
    if (!sameRevision) {
      if (!name) return;
      const playingUri = uri.startsWith("spotify:playlist:") ? state.context?.uri : track.linked_from?.uri ?? track.uri;
      if (playingUri && playingUri !== uri) return;
    }
    const artists = name ? (track.artists ?? []).map(artist => artist.name.trim()).filter(Boolean).join(", ") : "";
    const images = name ? track.album?.images ?? [] : [];
    const key = name ? JSON.stringify([track.uri, name, artists, images]) : "";
    if (sameRevision && this.observation.key === key) return;
    const observation = { revision, key };
    this.observation = observation;
    const cover_url = name ? await albumCover(images) : null;
    if (this.observation !== observation || (name && this.active?.revision !== revision)) return;
    const update = { revision, track: name ? { name, artists, cover_url } : null };
    const fingerprint = JSON.stringify([name ? track.uri : null, update]);
    this.reporting = this.reporting.then(async () => {
      if (this.sent === fingerprint) return;
      await this.report(update);
      this.sent = fingerprint;
    }).catch(() => {
      this.sent = undefined;
      if (this.observation === observation) this.observation = { revision };
    });
    return this.reporting;
  }

  close() {
    this.observe(null);
    this.closed = true;
    this.active = undefined;
  }

  async apply(desired) {
    if (desired.volume !== this.volume) {
      await this.player.setVolume(desired.volume / 100);
      this.volume = desired.volume;
    }
    if (this.closed) return;
    if (!desired.uri) {
      if (this.active) {
        await this.player.pause();
        this.active = undefined;
      }
      return;
    }
    if (this.active?.revision !== desired.revision || this.active?.uri !== desired.uri) {
      this.starting = true;
      try {
        await this.start(desired.revision);
      } finally {
        this.starting = false;
      }
      if (this.closed) return;
      this.active = desired;
      // The first SDK event can arrive before Spotify acknowledges the start.
      const stateVersion = this.stateVersion;
      this.player.getCurrentState().then(state => {
        if (this.active === desired && this.stateVersion === stateVersion) this.observe(state);
      }).catch(() => {});
    }
  }
}

function loadSdk() {
  return new Promise((resolve, reject) => {
    window.onSpotifyWebPlaybackSDKReady = () => resolve(window.Spotify);
    const script = document.createElement("script");
    script.src = "https://sdk.scdn.co/spotify-player.js";
    script.onerror = reject;
    document.head.append(script);
  });
}

export async function connectSpotify(button) {
  let player, playback, authorized, popup, deviceId, waitingForToken, retryAt = 0;
  let connecting = false;
  function renderButton(state, description = "", disabled = state === "connected") {
    button.dataset.state = state;
    button.title = description || button.getAttribute("aria-label");
    if (description) button.setAttribute("aria-description", description);
    else button.removeAttribute("aria-description");
    button.setAttribute("aria-disabled", String(disabled));
  }
  const showConnected = () => renderButton("connected", "Spotify 스피커가 연결됐어요.");
  const setup = () => {
    if (connecting || deviceId) return;
    connecting = true;
    const failed = () => {
      connecting = false;
      renderButton("attention", "Spotify 스피커를 열지 못했어요.");
    };
    player.connect().then(connected => {
      if (!connected) failed();
    }).catch(failed);
  };
  const giveToken = callback => request("/token", {}).then(
    ({ access_token }) => callback(access_token),
    () => { renderButton("attention", "Spotify 연결을 확인해 주세요."); },
  );

  try {
    const [sdk, initial] = await Promise.all([loadSdk(), request("/state")]);
    authorized = initial.connected;
    player = new sdk.Player({
      name: "SPIRA 스피커",
      getOAuthToken: callback => {
        if (authorized) giveToken(callback);
        else waitingForToken = callback;
      },
      volume: initial.volume / 100,
    });
  } catch {
    renderButton("attention", "Spotify 스피커를 열지 못했어요.", true);
    return;
  }

  renderButton("idle");

  player.addListener("ready", ({ device_id }) => {
    connecting = false;
    deviceId = device_id;
    playback = new SpeakerPlayback(player, revision => request("/play", { device_id, revision }));
    showConnected();
  });
  player.addListener("not_ready", () => {
    connecting = false;
    deviceId = undefined;
    playback?.close();
    renderButton("idle");
  });
  player.addListener("player_state_changed", state => playback?.observe(state));
  for (const event of ["initialization_error", "authentication_error", "account_error", "playback_error"]) {
    player.addListener(event, () => {
      if (!deviceId) connecting = false;
      renderButton("attention", "Spotify 연결 또는 재생을 확인해 주세요.");
    });
  }

  player.addListener("autoplay_failed", () => {
    renderButton("attention", "Spotify 스피커를 눌러 재생을 시작해 주세요.");
  });

  // Mount the SDK's playback element before the click that starts OAuth.
  // Its token callback stays pending until the popup authorizes this World.
  if (!authorized) setup();

  function completeAuthorization() {
    authorized = true;
    popup = undefined;
    renderButton("idle", "", true);
    if (waitingForToken) {
      giveToken(waitingForToken);
      waitingForToken = undefined;
    }
    setup();
  }

  button.addEventListener("click", () => {
    if (button.getAttribute("aria-disabled") === "true") return;
    // The SDK needs the click while the browser's user activation is still active.
    player.activateElement().catch(() => {
      renderButton("attention", "클릭하여 Spotify 스피커를 켜 주세요.");
    });
    if (deviceId) {
      playback.active = undefined;
      showConnected();
      return;
    }
    if (authorized) {
      renderButton("idle", "", true);
      setup();
      return;
    }
    popup = window.open(ROOT + "/connect", "spira-spotify", "popup,width=520,height=700");
    if (popup) renderButton("idle", "Spotify에서 연결을 승인해 주세요.");
    else renderButton("attention", "Spotify 연결 창을 열어 주세요.");
  });
  window.addEventListener("message", message => {
    if (!popup || message.origin !== location.origin || message.source !== popup) return;
    if (message.data === "spira-spotify-ready") {
      completeAuthorization();
    } else if (message.data === "spira-spotify-failed") {
      popup = undefined;
      renderButton("attention", "Spotify 연결을 완료하지 못했어요.");
    }
  });
  window.addEventListener("pagehide", () => {
    playback?.close();
    player.disconnect();
  });

  async function refresh() {
    try {
      if (deviceId) {
        const desired = await request("/state");
        if (!desired.connected) {
          playback?.close();
          player.disconnect();
          deviceId = undefined;
          authorized = false;
          renderButton("idle");
        } else if (deviceId && performance.now() >= retryAt) {
          await playback.apply(desired);
        }
      } else if (authorized || popup) {
        const { connected } = await request("/state");
        if (popup && !authorized && connected) {
          // OAuth can finish even if the provider isolated the popup from its opener.
          completeAuthorization();
        } else if (authorized && !connected) {
          authorized = false;
          renderButton("idle");
        }
      }
    } catch {
      retryAt = performance.now() + 5000;
    } finally {
      setTimeout(refresh, 1000);
    }
  }
  refresh();
}
