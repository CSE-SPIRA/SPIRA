const ROOT = "/sim/spotify";

async function request(path, data) {
  const options = { signal: AbortSignal.timeout(8000) };
  if (data !== undefined) Object.assign(options, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  });
  const response = await fetch(ROOT + path, options);
  if (!response.ok) throw new Error("Spotify unavailable");
  if (response.status !== 204) return response.json();
}

export class SpeakerPlayback {
  constructor(player, start, showTrack) {
    this.player = player;
    this.start = start;
    this.showTrack = showTrack;
  }

  async apply(desired) {
    if (desired.volume !== this.volume) {
      await this.player.setVolume(desired.volume / 100);
      this.volume = desired.volume;
    }
    if (!desired.uri) {
      if (this.active) {
        this.showTrack();
        await this.player.pause();
        this.active = undefined;
      }
      return;
    }
    if (this.active?.revision !== desired.revision || this.active?.uri !== desired.uri) {
      this.showTrack();
      await this.start(desired.revision);
      this.active = desired;
    }
    this.updateTrack(await this.player.getCurrentState());
  }

  updateTrack(state) {
    const track = state?.track_window?.current_track;
    const desired = this.active;
    const isPlaylist = desired?.uri.startsWith("spotify:playlist:");
    const matches = isPlaylist
      ? state?.context?.uri === desired.uri : track?.uri === desired?.uri;
    if (!desired || !track || state.paused || !matches) {
      this.showTrack();
      return;
    }
    const artist = track.artists?.map(item => item.name).filter(Boolean).join(", ");
    const image = track.album?.images?.find(item => /^https:\/\//.test(item.url))?.url;
    const labels = isPlaylist ? [desired.name, track.name, artist] : [desired.name || track.name, artist];
    this.showTrack(desired.id, {
      title: `재생 중: ${labels.filter(Boolean).join(" · ")}`, image,
    });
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

export function paintSpotifyTrack(container, track) {
  if (!container) return;
  container.hidden = !track;
  if (!track) {
    if (container.childNodes.length) container.replaceChildren();
    return;
  }
  if (container.title === track.title && container.dataset.cover === (track.image ?? "") &&
      container.childNodes.length) return;
  const text = document.createElement("span");
  text.textContent = container.title = track.title;
  container.dataset.cover = track.image ?? "";
  if (track.image) {
    const cover = document.createElement("img");
    cover.src = track.image;
    cover.alt = "";
    cover.referrerPolicy = "no-referrer";
    container.replaceChildren(cover, text);
  } else {
    container.replaceChildren(text);
  }
}

export async function connectSpotify(button, showTrack) {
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
    playback = new SpeakerPlayback(player, revision => request("/play", { device_id, revision }), showTrack);
    showConnected();
  });
  player.addListener("not_ready", () => {
    connecting = false;
    deviceId = undefined;
    showTrack();
    renderButton("idle");
  });
  player.addListener("player_state_changed", state => {
    if (deviceId) playback.updateTrack(state);
  });
  for (const event of ["initialization_error", "authentication_error", "account_error", "playback_error"]) {
    player.addListener(event, () => {
      showTrack();
      if (!deviceId) connecting = false;
      renderButton("attention", "Spotify 연결 또는 재생을 확인해 주세요.");
    });
  }

  player.addListener("autoplay_failed", () => {
    showTrack();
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
  window.addEventListener("pagehide", () => player.disconnect());

  async function refresh() {
    try {
      if (deviceId) {
        const desired = await request("/state");
        if (!desired.connected) {
          player.disconnect();
          deviceId = undefined;
          authorized = false;
          showTrack();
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
      showTrack();
      retryAt = performance.now() + 5000;
    } finally {
      setTimeout(refresh, 1000);
    }
  }
  refresh();
}
