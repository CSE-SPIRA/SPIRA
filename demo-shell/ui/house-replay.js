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

export function projectHouseFrame({ baseline, steps }, through, activeOrders = [], cleaningOrders = []) {
  const frame = { devices: new Map(baseline.devices.map(device => [device.id, { ...device }])),
    entrance: [...baseline.entrance], guests: baseline.guests, hasEntrance: baseline.has_entrance };
  for (const step of steps) {
    if (step.sequence > through) break;
    applyReplayStep(frame, step);
  }
  for (const order of cleaningOrders) {
    const step = steps.find(({ sequence }) => sequence === order);
    if (step?.device) applyReplayStep(frame, step);
  }
  for (const device of frame.devices.values()) {
    if (!activeOrders.includes(device.personOrder)) device.person = null;
  }
  return frame;
}

function applyReplayStep(run, step) {
  if (step.device) {
    const device = run.devices.get(step.device.id);
    Object.assign(device, step.device, { personAt: step.at, personOrder: step.sequence });
    if (step.device.changed) device.changeOrder = step.sequence;
    return;
  }
  run.entrance.push(step.entrance);
  run.guests = step.guests;
}

function replayMarkers(run, sequence, live) {
  const root = node("div", { id: "viewer-markers", className: "viewer-markers" });
  Object.assign(root.dataset, { worldEpoch: run.epoch, worldRevision: String(sequence) });
  if (live?.dataset.episodeChanges) root.dataset.episodeChanges = live.dataset.episodeChanges;
  const liveDevices = new Map([...live?.querySelectorAll("[data-device][data-values]") ?? []]
    .map(({ dataset }) => [dataset.device, dataset]));
  for (const device of run.devices.values()) {
    const marker = node("div", { className: "viewer-marker" });
    Object.assign(marker.dataset, {
      device: device.id, deviceType: device.type, deviceName: device.name, roomLabel: device.room_label,
      sceneZone: device.scene_zone, values: JSON.stringify(device.values), observation: device.observation,
    });
    if (device.content) marker.dataset.observedContent = device.content;
    if (device.display_brightness != null) marker.dataset.displayBrightness = String(device.display_brightness);
    if (device.job_id) marker.dataset.jobId = device.job_id;
    const media = liveDevices.get(device.id);
    if (media?.wallpaperImages || media?.speakerTrack) {
      const values = JSON.parse(media.values);
      if (media.wallpaperImages && values.ai_wallpaper === device.values.ai_wallpaper) {
        marker.dataset.wallpaperImages = media.wallpaperImages;
      }
      if (media.speakerTrack && values.play_music === device.values.play_music) marker.dataset.speakerTrack = media.speakerTrack;
    }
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

export function createHouseHistory(context, ui) {
  const { state, $, api, REPLAY } = context;
  let generation = 0;
  let trail, projection;

  function showMoment(moment, earlier) {
    const boundary = houseReplayBoundary(state);
    const live = ui.surface.getLiveMarkers();
    const baseline = moment.kind === "plan" || moment.kind === "end";
    const currentOrders = baseline ? [] : moment.insetOrders ?? [];
    const cleaners = new Set(moment.lines?.flatMap(line => line.observed
      .filter(({ cmd }) => cmd === "clean").map(({ device }) => device)));
    const starts = new Map();
    for (const order of [...currentOrders].sort((a, b) => a - b)) {
      const change = state.journal?.changes.get(order);
      if (cleaners.has(change?.device) && change.values?.job_status === "running" && !starts.has(change.device)) {
        starts.set(change.device, order);
      }
    }
    const orders = currentOrders.filter(order => {
      const start = starts.get(state.journal?.changes.get(order)?.device);
      return start === undefined || order <= start;
    });
    const through = baseline ? 0 : Math.max(0, ...orders, ...earlier.flatMap(step => step.insetOrders ?? []));
    const historical = state.house && !REPLAY && !state.serverReplay && boundary && state.journal?.epoch &&
      state.displayMarker?.epoch === state.journal.epoch &&
      (baseline || through < state.displayMarker.revision || starts.size && orders.length < currentOrders.length);
    const view = $("view");
    if (!historical) {
      if (projection) ui.surface.restoreLiveMarkers();
      projection = null;
      view.removeAttribute("data-history-status");
      return undefined;
    }
    const query = new URLSearchParams({ ...boundary, epoch: state.journal.epoch });
    const key = String(query);
    if (trail?.key !== key ||
        !trail.pending && (trail.failed ? trail.failedMoment !== moment.id : through > trail.revision)) {
      const reader = state.reader;
      const load = trail = { key, revision: state.displayMarker.revision, pending: true };
      api(`/demo/api/sim/replay?${query}`, {
        signal: AbortSignal.any([reader.signal, AbortSignal.timeout(8000)]),
      }).then(data => { load.data = data; })
        .catch(() => { load.failed = true; load.failedMoment = moment.id; })
        .finally(() => {
          load.pending = false;
          if (state.reader === reader && trail === load && state.page === "house") ui.house.renderTimeline();
        });
    }
    if (!trail.data) {
      view.setAttribute("data-history-status", trail.failed ? "failed" : "loading");
      return null;
    }
    view.removeAttribute("data-history-status");
    const cleaningOrders = [...starts.values()];
    const frameKey = `${key}:${through}:${orders.join(",")}:${cleaningOrders.join(",")}`;
    if (projection?.key !== frameKey || projection.live !== live || projection.markers !== $("viewer-markers")) {
      const frame = projectHouseFrame(trail.data, through, orders, cleaningOrders);
      frame.epoch = `house-timeline:${state.episodeId}:${key}`;
      // The projected state may go backwards, but renderer updates still arrive in order.
      const markers = replayMarkers(frame, ++generation, live);
      ui.surface.showReplayMarkers(markers);
      const snapshot = { devices: [...frame.devices.values()].map(device => ({
        logical_id: device.id, values: device.values, observation: device.observation,
      })) };
      projection = { key: frameKey, live, markers, snapshot, orders,
        displayReadings: new Map(snapshot.devices.map(device => [device.logical_id, device.values])) };
    }
    if (moment.kind === "end") {
      const ordersAtEnd = new Set(moment.insetOrders);
      const end = trail.data.steps.find(step => step.entrance?.signal === "empty" && ordersAtEnd.has(step.sequence));
      if (end) {
        const previous = trail.data.steps.findLast(step => step.sequence < end.sequence && step.entrance);
        return { ...projection, departingGuests: previous ? previous.guests : trail.data.baseline.guests };
      }
    }
    return projection;
  }

  return { showMoment };
}
