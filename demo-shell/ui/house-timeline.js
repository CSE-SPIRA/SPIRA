import { houseDevicePresentation } from "./chain.js";
import { esc, rows } from "./markup.js";
import { withSceneArtwork } from "./artwork/scene.js";
import { buildMoments, momentScene, sendScene } from "./scene-rules.js";
import { planPreviewMoments, savedPlanStage } from "./plan-preview.js";

// Timeline cells (R75): each planned step keeps one cell. A guest arrival and the lines it sets off form one cell;
// a waiting event and its occurrence share a key; a person's control belongs to the cell before it.
export function timelineCells(moments) {
  const cells = [];
  const byKey = new Map();
  const occurrences = new Map();
  const keyOf = new Map();
  moments.forEach((moment, index) => {
    if (moment.kind === "person" && cells.length) {
      cells.at(-1).people.push(index);
      return;
    }
    const lead = moment.follows && byKey.get(keyOf.get(moments.findIndex(({ id }) => id === moment.follows)));
    if (lead) {
      lead.members.push(index);
      return;
    }
    let key = moment.id;
    const waiting = /^waiting:(.+)$/.exec(moment.id);
    const event = /^event:(.+):[^:]+$/.exec(moment.id);
    if (waiting || event) {
      const name = (waiting ?? event)[1];
      const seen = occurrences.get(name) ?? 0;
      occurrences.set(name, seen + 1);
      key = seen ? `${moment.id}` : `event:${name}`;
    }
    keyOf.set(index, key);
    const cell = { head: index, members: [index], people: [] };
    byKey.set(key, cell);
    cells.push(cell);
  });
  cells.keyOf = (head) => keyOf.get(head);
  return cells;
}

export function createHouseTimeline(context, ui) {
  const { state, RECORDING, $, notice, REPLAY, observe, sleep, api } = context;
  let journalRead;
  let failedScene;

  function journalChanges() {
    return [...state.journal?.changes.values() ?? []];
  }

  function canEnterHouse() {
    if (state.serverReplay) return Boolean(savedPlanStage(state.trace, state.episodeId));
    return Boolean(state.episodeId && state.runPath === "house" && state.chain.ready.hub &&
      (RECORDING ? state.replay?.house.length : stepsSettled()));
  }

  // The house steps take their wording from the rationale (notice text) and the tags (step wording, focus).
  // The Hub plan comes with its receipt. Wait for both, so the steps shown on entering S6 keep their text.
  function stepsSettled() {
    return Boolean((state.rationale || state.rationaleMissing || !state.episode) && (!state.config.tagger || state.tagsReady));
  }

  function timeline() {
    if (state.serverReplay) return planPreviewMoments(savedPlanStage(state.trace, state.episodeId));
    if (RECORDING) return state.replay?.house.map(({ moment }) => moment) ?? [];
    const journal = journalChanges();
    const moments = buildMoments({
      chain: state.chain, actions: state.hub?.plan_actions?.[state.episodeId],
      relations: state.hub?.plan_lines?.[state.episodeId],
      guestWindows: state.hub?.guest_windows?.[state.episodeId], published: ui.presenter.publishedHouseMoments(),
      facts: journal.filter(({ event }) => event), journal, tags: state.tags,
      wording: state.scenes.house, since: state.episode?.shared_at,
    });
    const marker = state.displayMarker;
    if (REPLAY || !state.journal || !marker?.epoch || !Number.isFinite(marker.revision)) return moments;
    return moments.map(moment => moment.insetOrders?.some(order =>
      marker.epoch !== state.journal.epoch || order > marker.revision)
      ? { ...moment, awaitingViewer: true } : moment);
  }

  function currentMoment(scenes = timeline()) {
    return RECORDING ? scenes[state.replayStep] : scenes.find(({ id }) => id === state.homeId) ?? scenes[0];
  }

  function observedGuestLine(moment, moments) {
    return moments.find(({ follows, ready, awaitingViewer }) => ready && !awaitingViewer && follows === moment.id);
  }

  function selectHouseMoment(moment) {
    state.homeId = moment.id;
    state.playedMotion.clear();
    state.house?.closeSelection?.();
    ui.recording.log("house", { moment: ui.recording.recordedMoment(moment) });
  }

  function updateHousePresentation(moment) {
    if (state.serverReplay) {
      state.house?.setPresentation(new Map(moment.focusDevices.map(id => [id, { focused: true }])));
      return;
    }
    state.house?.setPresentation(houseDevicePresentation(state.chain, moment?.focusDevices, moment?.title));

  }

  function updateScene(moment, moments, historical) {
    if (!state.house || RECORDING || state.serverReplay || state.recordVisible) return;
    const motionKey = (line) => JSON.stringify([moment.id, line]);
    const result = momentScene(moment, {
      moments, items: state.chain.items, itemTasks: state.chain.item_tasks,
      itemTypes: state.itemTypes, vocabulary: state.sceneVocabulary,
      snapshot: historical?.snapshot ?? state.snapshot,
      displayReadings: historical?.displayReadings ?? state.displayReadings ?? null,
      devices: state.chain.devices, showArtwork: state.config.fixture,
      canPlay: (line) => !state.playedMotion.has(motionKey(line)),
    });
    if (!result) {
      state.house.clearScene();
      state.appliedScene = null;
      return;
    }
    const { scene, artwork, motions } = result;
    // A poll must not reset a scene or restart a motion that the audience already saw.
    const stable = JSON.stringify({ ...scene, artwork, slots: scene.slots.slice(0, scene.slots.length - motions.length) });
    if (state.appliedScene === stable && !motions.length) return;
    if (sendScene(state.house, state.validateScene, withSceneArtwork(scene, artwork), () =>
      ui.recording.log("scene", { moment: ui.recording.recordedMoment(moment), scene, artwork }))) {
      state.appliedScene = stable;
      for (const line of motions) state.playedMotion.add(motionKey(line));
    }
  }

  function renderTimeline({ follow = true } = {}) {
    const moments = timeline();
    ui.phone.renderEnding(moments);
    ui.phone.renderPhone();
    if (state.recordVisible) {
      state.house?.setCleaningMoment?.(false);
      state.house?.setGuestDeparture?.(null);
      const end = moments.findLast(({ kind, ready }) => kind === "end" && ready) ?? { id: "record", kind: "end" };
      ui.houseHistory.showMoment(end, []);
      updateHousePresentation({ focusDevices: [] });
      state.house?.setInsetOrders?.([], [], { reserveSpace: false });
      state.house?.setDeliveryMoment?.(null);
      if (state.appliedScene) {
        state.house?.clearScene();
        state.appliedScene = null;
      }
      state.house?.resize?.();
      ui.presenter.renderControls();
      return;
    }
    let current = currentMoment(moments);
    if (!current) {
      // A new order before its plan: leave nothing of the previous order's steps on screen.
      $("timeline").innerHTML = "";
      $("timeline").dataset.content = $("timeline").dataset.selected = "";
      $("home-title").textContent = "";
      return;
    }
    if (follow && state.followGuest && !state.homeBusy) {
      const observed = observedGuestLine(current, moments);
      if (observed) {
        state.followGuest = false;
        selectHouseMoment(observed);
        current = observed;
      }
    }
    const selected = RECORDING ? state.replayStep : moments.indexOf(current);
    const earlier = moments.slice(0, selected);
    const cleaning = current.cleaning ?? (current.lines
      ? current.lines.some(line => line.observed.some(({ cmd }) => cmd === "clean"))
      : current.kind === "line" && current.focusDevices?.some(id =>
        state.chain.devices.some(device => device.logicalId === id && device.type === "cleaner")));
    state.house?.setCleaningMoment?.(Boolean(cleaning));
    const lastGuestEvent = earlier.findLast(({ kind, ready }) => ready && (kind === "guests" || kind === "end"));
    const guestEnd = !state.serverReplay && current.kind === "end" && current.ready && lastGuestEvent?.kind === "guests";
    if (!guestEnd) state.house?.setGuestDeparture?.(null);
    const historical = ui.houseHistory.showMoment(current, earlier);
    const departing = historical?.departingGuests === undefined
      ? (guestEnd ? { at: lastGuestEvent.at, count: 3 } : null) : historical.departingGuests;
    state.house?.resize?.();
    updateHousePresentation(current);
    if (!REPLAY && !state.serverReplay && historical !== null) {
      const orders = current.kind === "end" ? [] : historical?.orders ?? current.insetOrders ?? [];
      state.house?.setInsetOrders?.(orders, earlier.map(moment => moment.insetOrders ?? []));
    }
    const title = current.follows ? state.scenes.house.guests.title
      : current.kind === "line" ? state.scenes.house.line.title : current.title;
    $("home-title").textContent = [current.story, title,
      current.changedCount ? `${current.changedCount}개 바뀜` : ""].filter(Boolean).join(" · ");
    const steps = $("timeline");
    // One cell per planned step, fixed from the moment the plan is shown: an arrival and the lines it sets off
    // share the guest cell, and a person's control is marked on the cell it happened in (no new cell).
    const cells = timelineCells(moments);
    const cellMarkup = cells.map(({ head, members, people }) => {
      const moment = moments[head];
      const timing = moment.at && moment.story
        ? `<time class="timeline-time" datetime="${esc(moment.at)}">${esc(moment.story)}</time>`
        : moment.kind === "planned" || moment.planText?.length
          ? `<span class="timeline-time">${esc(moment.story || moment.title)}</span>` : "";
      const followers = members.slice(1).map(index => moments[index]);
      const planText = [...new Set([...moment.planText ?? [], ...followers.flatMap(step => step.planText ?? [])])];
      const labels = planText.length
        ? [...((moment.kind === "delivery" && moment.at) || followers.length ? [moment.title] : []), ...planText]
        : [moment.title];
      const inCell = members.includes(selected) || people.includes(selected);
      if (inCell && guestEnd && departing?.count > 0) labels.push("손님 나감");
      const ready = members.some(index => moments[index].ready);
      const past = ready && Math.max(...members, ...people) < selected;
      const pick = inCell ? selected : head;
      const blocked = state.homeBusy || moment.awaitingViewer || !ready;
      return `<li${moment.kind === "delivery" && moment.planText?.length ? " class=\"delivery-plan\"" : ""}><button type="button" data-step="${pick}"
      ${inCell ? 'aria-current="step"' : ""}
      ${past ? 'class="past"' : ""}
      ${blocked ? "disabled" : ""}>
      ${timing}${labels.map(label => `<span class="timeline-title">${esc(label)}</span>`).join("")}${people.length
        ? `<span class="timeline-person">사람 조작 ${people.length}</span>` : ""}${ready ? "" : `<small>${moment.state === "off" ? "꺼짐" : "대기"}</small>`}
      </button></li>`;
    });
    const markup = cellMarkup.join("");
    if (steps.dataset.content !== markup) {
      const focused = steps.contains(document.activeElement);
      const keys = cells.map(({ head }) => cells.keyOf(head)).join("\n");
      const items = [...steps.querySelectorAll?.(":scope > li") ?? []];
      if (steps.dataset.keys === keys && items.length === cellMarkup.length) {
        // Same cells as before: change only the cells that differ, so the strip does not redraw.
        cellMarkup.forEach((cell, index) => { if (items[index].outerHTML !== cell) items[index].outerHTML = cell; });
      } else {
        steps.innerHTML = markup;
      }
      steps.dataset.content = markup;
      steps.dataset.keys = keys;
      if (focused) (steps.querySelector('[aria-current="step"]:enabled') || $("next")).focus({ preventScroll: true });
    }
    if (steps.dataset.selected !== current.id) {
      steps.dataset.selected = current.id;
      const button = steps.querySelector('[aria-current="step"]');
      if (button) {
        const left = button.offsetLeft, right = left + button.offsetWidth;
        const target = Math.max(right - steps.clientWidth, Math.min(left, steps.scrollLeft));
        if (typeof steps.scrollTo === "function") steps.scrollTo({ left: target, behavior: "smooth" });
        else steps.scrollLeft = target;
      }
    }
    // A visual layer failure must not leave the timeline or Next button on an older step.
    try {
      if (historical !== null) {
        state.house?.setDeliveryMoment?.(current.kind === "delivery" && current.ready ? current.id : null);
        updateScene(current, moments, historical);
        if (guestEnd) state.house?.setGuestDeparture?.(departing?.count > 0
          ? { id: current.id, arrival: departing.at, count: departing.count } : null);
      }
      failedScene = undefined;
    } catch (error) {
      if (failedScene !== current.id) console.error("House scene failed", current.id, error);
      failedScene = current.id;
    }
    ui.presenter.renderControls();
    if (state.recordLink) {
      const end = moments.findLastIndex(({ kind, ready }) => kind === "end" && ready);
      if (end >= 0) {
        state.recordLink = false;
        goHouse(end);
        openRecord();
      }
    }
  }

  function goHouse(index, { followGuest = false } = {}) {
    const moments = timeline();
    const moment = moments[index];
    const selected = RECORDING ? state.replayStep : moments.indexOf(currentMoment(moments));
    if (!moment?.ready || moment.awaitingViewer || state.homeBusy || index === selected) return false;
    notice();
    state.recordOpen = state.recordRequested = false;
    if (RECORDING) {
      state.replayStep = index;
      ui.recording.playReplayVisit();
      return true;
    }
    state.pendingClockLines.clear();
    state.followGuest = !REPLAY && moment.kind === "guests" && followGuest && !observedGuestLine(moment, moments);
    selectHouseMoment(moment);
    renderTimeline({ follow: false });
    return true;
  }

  function refreshJournal() {
    const { reader, journal } = state;
    if (journalRead && journalRead.reader === reader) return journalRead.pending;
    const query = new URLSearchParams({ after: journal?.revision ?? 0, epoch: journal?.epoch ?? "" });
    const pending = api(`/demo/api/sim/journal?${query}`, { signal: AbortSignal.timeout(2500) })
      .then(({ world_epoch: epoch, world_revision: revision, changes }) => {
        if (state.reader !== reader) return;
        const rows = epoch === journal?.epoch ? journal.changes : new Map();
        for (const change of changes) rows.set(change.sequence, change);
        state.journal = { epoch, revision, changes: rows };
        if (state.page === "house") renderTimeline();
      })
      .finally(() => { if (journalRead?.pending === pending) journalRead = null; });
    journalRead = { reader, pending };
    return pending;
  }

  function acceptHub(hub) {
    state.hub = hub;
    ui.reasoning.refreshChain();
    ui.presenter.resolveHouseLink();
    if (state.page === "reason") ui.reasoning.renderReason();
    else renderTimeline();
  }

  async function refreshHub() {
    const { reader } = state;
    const hub = await observe("hub", "/demo/api/hub", { signal: AbortSignal.timeout(2500) });
    if (state.reader !== reader) return;
    acceptHub(hub);
  }

  async function pollHouse() {
    for (let tick = 0; ; tick += 1) {
      if (state.resetting) {
        await sleep(800);
        continue;
      }
      const inHouse = state.page === "house";
      if (!REPLAY && state.config.tagger && state.episodeId) void ui.episode.readTags();
      const reads = inHouse ? [ui.surface.refreshSnapshot(), ui.surface.refreshHouseMarkers(), refreshJournal()] : [];
      if ((inHouse || state.houseLink || state.chain.cardReady) && state.episodeId && tick % 4 === 0) {
        const reader = state.reader;
        reads.push(state.recordRequested ? ui.episode.refreshCards().finally(() => {
          if (state.reader === reader && !state.finalMemory) return ui.episode.refreshMemory();
        }) : ui.episode.refreshCards());
      }
      if (state.config.hub) {
        reads.push(refreshHub());
      }
      reads.push(ui.presenter.readClock());
      await Promise.allSettled(reads);
      // Advance a manually requested clock step only once World has recorded a change.
      if (inHouse && state.page === "house" && !state.recordRequested && state.pendingClockLines.size) {
        const moment = timeline().find(({ id, ready, awaitingViewer }) => ready && !awaitingViewer && state.pendingClockLines.has(id));
        if (moment) {
          state.pendingClockLines.delete(moment.id);
          state.followGuest = false;
          selectHouseMoment(moment);
          renderTimeline();
        } else if (Date.now() >= state.pendingClockUntil) {
          state.pendingClockLines.clear();
          renderTimeline();
        }
      }
      if (inHouse) void ui.surface.loadHouse();
      await sleep(800);
    }
  }

  function openHouseView() {
    renderTimeline();
    state.house?.resize();
    void ui.surface.loadHouse();
  }

  function houseEnded(moments) {
    return moments.some(({ kind, ready }) => kind === "end" && ready) ||
      // An order with no card ends once every step it has (delivery, notices) has happened.
      (!RECORDING && !state.chain.cards.length && moments.length > 1 && moments.every(({ ready }) => ready)) ||
      RECORDING && state.replay.house.at(-1)?.frame.finalMemory;
  }

  function openRecord({ refresh = true } = {}) {
    if (!canEnterHouse()) return;
    state.recordOpen = state.recordRequested = true;
    state.mapOpen = false;
    $("phone-content").scrollTop = 0;
    renderTimeline();
    if (refresh && !RECORDING) {
      const reader = state.reader;
      void ui.episode.refreshCards().then(() => {
        if (state.reader === reader) return ui.episode.refreshMemory();
      });
    }
  }

  return {
    canEnterHouse, currentMoment, renderTimeline, timeline, refreshJournal, journalChanges, goHouse, openHouseView, houseEnded,
    openRecord, updateHousePresentation, pollHouse,
  };
}
