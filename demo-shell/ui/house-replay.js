import { displayTime } from "./story-time.js";

export function houseReplayBoundary({ trace, episodeId, config, chain }) {
  if (trace?.episode_id === episodeId) {
    const stage = trace.stages.find(({ name }) => name === "s5");
    const received = Date.parse(trace.started_at);
    if (stage?.state === "done" && Number.isFinite(stage.done_s) && Number.isFinite(received)) {
      return { at: new Date(received + stage.done_s * 1000).toISOString(), clock: "wall" };
    }
  }
  // In the fixture the first plan receipt is the available pre-execution boundary.
  if (config?.fixture && Number.isFinite(Date.parse(chain.receipt?.at))) {
    return { at: chain.receipt.at, clock: "story" };
  }
}

function node(tag, { id = "", className = "", textContent = "" } = {}) {
  return Object.assign(document.createElement(tag), { id, className, textContent });
}

function replayMarkers(run, sequence) {
  const root = node("div", { id: "viewer-markers", className: "viewer-markers" });
  Object.assign(root.dataset, { worldEpoch: run.epoch, worldRevision: String(sequence) });
  for (const device of run.devices.values()) {
    const marker = node("div", { className: "viewer-marker" });
    Object.assign(marker.dataset, {
      device: device.id, deviceType: device.type, deviceName: device.name, roomLabel: device.room_label,
      sceneZone: device.scene_zone, values: JSON.stringify(device.values), observation: device.observation,
    });
    if (device.content) marker.dataset.observedContent = device.content;
    if (device.display_brightness != null) marker.dataset.displayBrightness = String(device.display_brightness);
    if (device.job_id) marker.dataset.jobId = device.job_id;
    if (device.changeOrder) {
      Object.assign(marker.dataset, { changeOrder: String(device.changeOrder),
        beforeContent: device.before_content, afterContent: device.content });
    } else marker.setAttribute("data-resting", "");
    if (device.person) {
      Object.assign(marker.dataset, { insetPerson: device.person, personAt: device.personAt, personFigure: device.figure });
    }
    const tile = node("article", { className: "home-device" });
    tile.append(node("h3", { textContent: device.name }));
    if (device.content) tile.append(node("p", { className: "device-value", textContent: device.content }));
    marker.append(tile);
    root.append(marker);
  }
  if (run.hasEntrance) {
    const entrance = node("div", { id: "entrance-observations", className: "viewer-marker" });
    const tile = node("div", { className: "home-device" });
    const latest = run.entrance.at(-1);
    if (run.guests) Object.assign(entrance.dataset, { guestArrival: run.guests.at, guestCount: String(run.guests.count) });
    if (latest) {
      tile.append(node("h3", { id: "entrance-summary", textContent: latest.label }));
      const history = node("ul", { className: "entrance-history" });
      for (const signal of run.entrance.toReversed()) {
        const fact = node("li", { textContent: signal.label });
        Object.assign(fact.dataset, { signal: signal.signal, changeOrder: String(signal.order) });
        history.append(fact);
      }
      tile.append(history);
    } else entrance.setAttribute("data-resting", "");
    entrance.append(tile);
    root.append(entrance);
  }
  return root;
}

function wait(ms, signal) {
  if (!ms || signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

export function createHouseReplay(context, ui) {
  const { state, $, api, notice, REPLAY } = context;
  let generation = 0;

  function canStart() {
    return !REPLAY && state.page === "house" && !state.recordRequested && Boolean(
      state.house && state.journal?.epoch && houseReplayBoundary(state));
  }

  function stop({ refresh = true } = {}) {
    const run = state.houseReplay;
    if (!run) return;
    state.houseReplay = null;
    run.abort.abort();
    $("phone-dock").inert = $("house-timeline").inert = false;
    ui.surface.restoreLiveMarkers();
    if (!refresh) return;
    ui.house.renderTimeline();
    void Promise.allSettled([ui.surface.refreshSnapshot(), ui.surface.refreshHouseMarkers(), ui.house.refreshJournal()]);
  }

  async function play() {
    const boundary = houseReplayBoundary(state);
    if (!canStart() || state.houseBusy || state.houseReplay || state.reactionPending || state.resetting) return;
    const speed = $("house-replay-speed").value === "2" ? 2 : 1;
    const run = { epoch: `house-playback-${++generation}`, abort: new AbortController() };
    const { signal } = run.abort;
    const query = new URLSearchParams({ ...boundary, epoch: state.journal.epoch });
    state.houseReplay = run;
    notice();
    $("phone-dock").inert = $("house-timeline").inert = true;
    $("home-running").textContent = "집 기록 읽는 중";
    ui.presenter.renderControls();
    try {
      const { baseline, steps } = await api(`/demo/api/sim/replay?${query}`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      });
      if (signal.aborted) return;
      Object.assign(run, { devices: new Map(baseline.devices.map(device => [device.id, device])),
        entrance: baseline.entrance, guests: baseline.guests, hasEntrance: baseline.has_entrance });
      state.house.closeSelection();
      state.house.clearScene();
      state.house.setPresentation(new Map());
      state.appliedScene = null;
      $("home-title").textContent = "계획 확정 직후";
      $("home-running").textContent = `집 다시 보기 · ${speed}×`;
      ui.surface.showReplayMarkers(replayMarkers(run, 0));
      await wait(600 / speed, signal);

      let elapsed = 0;
      for (const step of steps) {
        await wait((step.offset_ms - elapsed) / speed, signal);
        if (signal.aborted) return;
        elapsed = step.offset_ms;
        let label;
        if (step.device) {
          const device = run.devices.get(step.device.id);
          Object.assign(device, step.device, { personAt: step.at });
          if (step.device.changed) device.changeOrder = step.sequence;
          label = device.name;
        } else {
          run.entrance.push(step.entrance);
          run.guests = step.guests;
          label = step.entrance.label;
        }
        $("home-title").textContent = [displayTime(step.at), label].filter(Boolean).join(" · ");
        ui.surface.showReplayMarkers(replayMarkers(run, step.sequence));
      }
      if (!signal.aborted) $("home-running").textContent = steps.length ? "다시 보기 완료" : "다시 볼 변경이 없어요.";
    } catch {
      if (signal.aborted) return;
      stop();
      notice("집 다시 보기에 필요한 기록을 확인하지 못했어요.");
    }
  }

  return { play, stop, canStart };
}
