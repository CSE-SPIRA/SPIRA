import { rehearsalControls } from "./wire.js";
import { buildPresenterCues, canObserveLine, receivedGuestWindows } from "./presenter-cues.js";
import { STAGE_NAMES } from "./flow.js";
import { savedPlanStage } from "./plan-preview.js";

export function createPresenter(context, ui) {
  const { state, observe, RECORDING, QUIET_END, notice, exchange, sleep, $, REPLAY, MANUAL, PHONE_CLOCK } = context;

  // The Hub and Simulator follow the Server's story clock independently.
  const FIXTURE_LEAD_MS = 5000;
  const RAMP_SECONDS = 1;
  const RESET_CONFIRM_MS = 5000;
  // A house change that follows an event (the party mood, the restore) may lag it; never wait longer than this.
  const FOLLOW_UP_MS = 30000;
  let clockRead;
  let momentRead;
  let pendingCue;
  let resetArmedUntil = 0;
  const eventSeen = new Map();

  function disarmReset() {
    if (!resetArmedUntil) return;
    resetArmedUntil = 0;
    for (const id of ["reset-top", "reset-notice"]) $(id).textContent = "새로 시작";
    if (!state.resetting) $("reset-status").textContent = "";
  }

  const missingRoute = (status) => [404, 405, 501].includes(status);

  function markClockMissing(status) {
    if (!missingRoute(status)) return;
    state.clockMissing = true;
    state.clock = null;
    renderControls();
  }

  function momentsPath(episodeId) {
    const query = episodeId && !state.config.fixture ? `?${new URLSearchParams({ episode_id: episodeId })}` : "";
    return "/demo/api/server/v1/demo/moments" + query;
  }

  function readMoments(episodeId) {
    return observe("moments", momentsPath(episodeId), { signal: AbortSignal.timeout(2500) },
      { transform: (data) => data.filter((entry) => !entry.episode_id || entry.episode_id === episodeId) });
  }

  // The rehearsal clock is optional. Stop polling it when the peer says it is unavailable.
  function readClock() {
    if (!state.config.server || state.clockMissing) return null;
    const { reader } = state;
    if (clockRead && clockRead.reader === reader) return clockRead.pending;
    const pending = observe("clock", "/demo/api/server/v1/demo/clock", { signal: AbortSignal.timeout(2500) })
      .then(async (clock) => {
        if (state.reader !== reader) return null;
        if (!(clock.version < state.clock?.version)) state.clock = clock;
        const ready = state.chain.ready.hub;
        if (!momentRead || momentRead.reader !== reader || momentRead.ready !== ready) {
          try {
            const moments = await readMoments(state.episodeId);
            if (state.reader !== reader) return null;
            state.publishedMoments = moments;
            state.clockMoments = true;
            momentRead = { reader, ready };
          } catch ({ status }) {
            if (state.reader !== reader) return null;
            if (missingRoute(status)) momentRead = { reader, ready };
          }
        }
        renderControls();
        return state.clock;
      })
      .catch(({ status }) => {
        if (state.reader === reader) markClockMissing(status);
        return state.clock;
      })
      .finally(() => { if (clockRead?.pending === pending) clockRead = null; });
    clockRead = { reader, pending };
    return pending;
  }

  function clockNow() {
    if (RECORDING) return state.replayTime ?? null;
    const clock = state.clock;
    if (!clock) return null;
    const real = Date.now();
    const anchor = Date.parse(clock.real_at);
    const story = Date.parse(clock.story_at);
    const until = clock.ramp_until ? Date.parse(clock.ramp_until) : null;
    if (until !== null && real > until) return story + (until - anchor) * clock.rate + (real - until);
    return story + (real - anchor) * clock.rate;
  }

  function clockOptions(signal) {
    const timeout = AbortSignal.timeout(12000);
    return {
      method: "POST", headers: { "Content-Type": "application/json" },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    };
  }

  async function postClock(target, options, reader) {
    const clock = await observe("clock", "/demo/api/clock", {
      ...options, body: JSON.stringify({ advance_to: new Date(target).toISOString(), over_seconds: RAMP_SECONDS }),
    });
    if (state.reader === reader && !state.clockMissing && !(clock.version < state.clock?.version)) state.clock = clock;
    return clock;
  }

  async function moveClockTo(scene, { episodeId, signal } = {}) {
    if (state.resetting || !await readClock() || signal?.aborted) return;
    const reader = state.reader;
    const episode = new URLSearchParams({ episode_id: episodeId });
    const moments = await readMoments(episodeId).catch((error) => {
      if (missingRoute(error.status)) return [];
      throw error;
    });
    if (state.clockMissing) return;
    if (state.resetting || state.reader !== reader) return;
    const forQuiet = scene === QUIET_END;
    const moment = forQuiet ? moments.find(({ event }) => event === scene.event)
      : moments.filter(({ at, event }) => event !== QUIET_END.event && Date.parse(at) > clockNow() + 1000)
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
    if (!moment) {
      if (!forQuiet) notice("앞으로 남은 시연 시각이 없어요.");
      return;
    }
    const now = clockNow();
    if (now === null || signal?.aborted) return;
    const target = Date.parse(moment.at) -
      (state.config.fixture && !forQuiet && moment.kind === "time" ? FIXTURE_LEAD_MS : 0);
    if (forQuiet) {
      state.quietEnd = target;
      if (state.quietRamped.has(episodeId) || target <= now) return;
      state.quietRamped.add(episodeId);
      if (state.page === "reason") ui.reasoning.renderReason();
    } else if (target <= now + 1000) {
      return;
    }
    const clockLines = forQuiet ? [] : ui.house.timeline().filter(({ ready, at, lines }) =>
      !ready && lines?.some(({ when }) => when.time) && Date.parse(at) <= Date.parse(moment.at));
    const message = forQuiet ? "주문을 기다리는 시간을 앞당겨요." : "다음 시연 시각으로 시간을 보내요.";
    notice(message);
    try {
      const options = clockOptions(signal);
      if (forQuiet || state.config.fixture) {
        await postClock(target, options, reader);
      } else {
        const result = await exchange(`/demo/api/clock/next?${episode}`, {
          ...options, body: JSON.stringify({ over_seconds: RAMP_SECONDS }),
        });
        if (state.reader !== reader) return;
        if (!result.ok) {
          if (result.status === 404 && result.body?.message === "No story moments remain") {
            notice("앞으로 남은 시연 시각이 없어요.");
            return;
          }
          markClockMissing(result.status);
          if (state.clockMissing) return;
          throw new Error(result.status);
        }
        ui.recording.log("presenter", { action: "clock", status: result.status, result: result.body });
        await readClock();
      }
      if (state.reader === reader && clockLines.length) {
        for (const { id } of clockLines) state.pendingClockLines.add(id);
        state.pendingClockUntil = Date.now() + FOLLOW_UP_MS;
      }
    } finally {
      if ($("notice").textContent === message && !signal?.aborted) notice();
    }
  }

  async function presenterAction({ name, event }, { select = true } = {}) {
    if (REPLAY || state.serverReplay || state.homeBusy ||
        (select && pendingCue) || !ui.house.canEnterHouse()) return false;
    state.homeBusy = true;
    renderControls();
    const { reader } = state;
    let focus;
    try {
      if (name === "clock") {
        await moveClockTo(null, { episodeId: state.episodeId, signal: reader.signal });
      } else {
        await ui.house.refreshJournal();
        if (state.reader !== reader) return false;
        const { epoch, revision } = state.journal;
        state.pendingClockLines.clear();
        const path = event ? "/demo/api/home/" : "/demo/api/person/";
        const result = await exchange(path + name, { method: "POST", signal: AbortSignal.timeout(8000) })
          .catch(() => null);
        if (state.reader !== reader) return false;
        if (result) {
          ui.recording.log("presenter", { action: name, status: result.status, result: result.body });
          if (!result.ok && result.status >= 400 && result.status < 500 && result.status !== 408) {
            notice("집에서 변경을 실행하지 못했어요.");
            return false;
          }
        }
        const deadline = Date.now() + FOLLOW_UP_MS;
        do {
          await Promise.allSettled([ui.house.refreshJournal(), ui.surface.refreshSnapshot(), ui.surface.refreshHouseMarkers()]);
          if (state.reader !== reader || state.journal?.epoch !== epoch) return false;
          focus = ui.house.journalChanges().find(({ sequence, event: observed, device, at }) =>
            sequence > revision && observed === (event ?? "person") &&
            (event || device === "light_01") &&
            (!result?.body?.occurred_at || Date.parse(at) === Date.parse(result.body.occurred_at)));
          if (focus) break;
          await sleep(250);
        } while (state.reader === reader && Date.now() < deadline);
        if (!focus) {
          notice("집에서 변경을 확인하지 못했어요.");
          return false;
        }
      }
      return true;
    } catch {
      if (state.reader === reader) notice("집에서 변경을 확인하지 못했어요.");
      return false;
    } finally {
      if (state.reader === reader) {
        state.homeBusy = false;
        const index = select && focus ? ui.house.timeline().findIndex((moment) => moment.ready && moment.event === focus.event &&
          Date.parse(moment.at) === Date.parse(focus.at) && (!focus.device || moment.focusDevices.includes(focus.device)))
          : -1;
        if (!ui.house.goHouse(index, { followGuest: event === "guest_arrived" })) ui.house.renderTimeline();
      }
    }
  }

  function showPage(page, { step } = {}) {
    if (page === "house" && !ui.house.canEnterHouse()) return;
    const focusedPanel = (page === "reason" ? $("home") : $("reason")).contains(document.activeElement);
    state.page = page;
    $("reason").hidden = page !== "reason";
    $("home").hidden = page !== "house";
    $("orders").hidden = page !== "reason" || !state.config.fixture;
    if (page === "house") state.auto = null;
    else state.mapOpen = state.recordOpen = state.recordVisible = false;
    document.querySelectorAll("[data-page]").forEach((button) =>
      button.setAttribute("aria-pressed", String(button.dataset.page === page)));
    if (page === "house") {
      ui.house.openHouseView();
      ui.reasoning.renderStageIndicator();
    } else if (step !== undefined) {
      state.recordRequested = false;
      state.logOpen = null;
      ui.reasoning.setStep(step);
    } else {
      ui.reasoning.renderReason();
      if (state.episodeId) ui.reasoning.autoAdvance();
    }
    if (focusedPanel) (document.querySelector(`[data-page="${page}"]`)).focus({ preventScroll: true });
  }

  function enterHouse() {
    if (!ui.house.canEnterHouse()) return;
    if (RECORDING) {
      ui.recording.playReplayVisit();
      showPage("house");
      if (!MANUAL) void ui.recording.playRecordedHouse();
      return;
    }
    ui.recording.log("house", { moment: ui.recording.recordedMoment(ui.house.currentMoment()) });
    showPage("house");
    if (!state.serverReplay) {
      void Promise.allSettled([ui.surface.refreshSnapshot(), ui.surface.refreshHouseMarkers(), ui.house.refreshJournal()]);
    }
  }

  function tickClock() {
    const now = clockNow();
    if (now !== null) $("phone-time").textContent = PHONE_CLOCK.format(now);
    const second = Math.floor(performance.now() / 1000);
    if ((state.waiting || state.retryUntil > 0) && second !== state.indicatorSecond) {
      state.indicatorSecond = second;
      ui.reasoning.renderStageIndicator();
    }
    requestAnimationFrame(tickClock);
  }

  function canUsePhoneMap() {
    return ui.house.canEnterHouse() && !state.draft && (state.page === "house" || state.step >= ui.reasoning.reasonStep("plan"));
  }

  function cueMomentIndex(cue, moments) {
    const index = moments.findIndex(moment => moment.ready && !moment.awaitingViewer &&
      (cue.kind === "time" ? moment.id === cue.momentId : moment.event === cue.event));
    if (index < 0 || cue.event !== "event_end") return index;
    const key = moments[index].id;
    if (!eventSeen.has(key)) eventSeen.set(key, Date.now());
    return Date.now() - eventSeen.get(key) >= FOLLOW_UP_MS || !partyStillShowing(moments) ? index : -1;
  }

  // The party's device changes (TV scene, mood light) are still what the World reads.
  function partyStillShowing(moments) {
    const readings = new Map(ui.house.journalChanges().filter(({ device }) => device)
      .map(({ device, values }) => [device, values]));
    return moments.some(({ follows, ready, lines }) => ready && follows && lines.some(({ observed }) =>
      observed.some(({ device, cmd, values }) => readings.has(device) && values && Object.hasOwn(values, cmd) &&
        JSON.stringify(readings.get(device)[cmd]) === JSON.stringify(values[cmd]))));
  }

  function publishedHouseMoments() {
    if (state.clock && !state.cueClockMissing && momentRead?.reader === state.reader) return state.publishedMoments;
  }

  function nextCue(moments, current) {
    if (state.serverReplay) {
      if (state.page === "house") return current + 1 < moments.length ? { id: "preview-step", label: "예정 작업" } : {};
      if (state.step >= ui.reasoning.reasonStep("plan")) {
        return canUsePhoneMap() ? { id: "preview-house", label: "집에서 계획 보기" } : {};
      }
      if (!ui.reasoning.canMoveReasonForward()) return { wait: "다음 단계 결과" };
      return { id: "step", label: STAGE_NAMES[state.scenes.reason[ui.reasoning.nextReasonStep()]?.id] ?? "다음 단계" };
    }
    const clock = Boolean(state.clock && !state.cueClockMissing);
    const cues = buildPresenterCues({
      path: state.draft || !state.episodeId ? ui.phone.draftPath() : state.runPath, chain: state.chain, timeline: moments,
      published: publishedHouseMoments(), clock,
      guestWindows: receivedGuestWindows(state.hub?.plan_lines?.[state.episodeId], state.hub?.guest_windows?.[state.episodeId]),
    });
    const named = (id) => cues.find((cue) => cue.id === id);
    if (state.sharing) return { wait: "주문 접수" };
    if (!state.episodeId || state.draft) {
      if (!state.config.server) return { wait: "서버 연결" };
      return $("phone-dock").hidden ? { wait: "주문 접수" } : named("share");
    }
    if (state.page === "reason") {
      // The presenter log has no phone card to tap yet: after S5 the next cue is the house.
      if (state.step >= ui.reasoning.reasonStep("plan") && (state.cardOpen || !state.cards.length || ui.reasoning.logMode())) {
        // Nothing went to the home (no card, and S5 dropped every notice): the run ends after S5.
        const s5 = savedPlanStage(state.trace, state.episodeId);
        if (s5 && s5.plan_version == null && !state.cards.length && !ui.house.canEnterHouse()) return {};
        if (named("house")) return canUsePhoneMap() ? named("house") : { wait: "집의 계획 수신" };
        return state.chain.cardReady || state.readProblems.cards ? {} : { wait: "준비 카드" };
      }
      // Log mode before the plan: "다음" walks the stages again (also after "이전").
      if (ui.reasoning.logMode()) {
        if (!ui.reasoning.canMoveReasonForward()) return { wait: "다음 단계 결과" };
        const next = state.scenes.reason[ui.reasoning.nextReasonStep()];
        return { id: "step", label: STAGE_NAMES[next?.id] ?? "다음 단계" };
      }
      if (state.cardOpen) return { wait: "준비 계획" };
      if ((state.cards.length && ui.reasoning.canPresentCard()) ||
          (MANUAL && !state.auto && ui.reasoning.canMoveReasonForward())) return named("card");
      return { wait: "준비 카드와 판단 장면" };
    }
    if (state.recordRequested) return state.recordVisible ? {} : { wait: "관찰 결과와 이 집의 기억" };
    if (!state.snapshot || !state.houseMarkup) return { wait: "집 상태" };
    const now = clockNow() ?? Date.now();
    const selected = moments[current];
    if (selected?.kind === "guests" && moments.some(moment => !moment.ready &&
        (moment.follows === selected.id || moment.id === "waiting:guest_arrived") && moment.lines.some(canObserveLine))) {
      if (!eventSeen.has(selected.id)) eventSeen.set(selected.id, Date.now());
      if (Date.now() - eventSeen.get(selected.id) < FOLLOW_UP_MS) return { wait: "손님 맞이 준비 확인" };
    }
    for (let index = current + 1; index < moments.length; index++) {
      const moment = moments[index];
      const cue = cues.find(entry => entry.kind === "time" && entry.momentIds.includes(moment.id)) ??
        cues.find(entry => entry.kind === "event" &&
          (entry.event === moment.event || moment.id === `waiting:${entry.event}`));
      if (moment.awaitingViewer) return { wait: "집 화면 반영" };
      if (moment.ready) {
        const label = cue?.label ?? (moment.follows ? "손님 맞이 준비" :
          moment.kind === "line" ? moment.story?.split(" ").at(-1) || moment.title : moment.title);
        return { id: "house-step", label, index };
      }
      if (!cue || cue.kind === "event" && moments.some(entry => entry.ready && entry.event === cue.event)) continue;
      if (cue.until !== undefined && now >= cue.until) continue;
      if (!state.clockMissing && !state.cueClockMissing && (momentRead?.reader !== state.reader || !momentRead?.ready)) {
        return { wait: "시연 시계 확인" };
      }
      if (!clock && cue.target > now) return { wait: cue.label + " 시각" };
      return { ...cue, momentId: moment.id };
    }
    return named("record") ?? {};
  }

  let autoRecordFor = null;

  function updateCue(moments, index) {
    // The App turns its card into the memory sheet as soon as the Server's verdict is in; the page follows at
    // once with step 7 so the phone and the record show the same moment (12-01).
    if (!REPLAY && !state.serverReplay && state.config?.server && !state.config.fixture &&
        state.page === "house" && !state.recordRequested && !pendingCue && !state.resetting &&
        state.sharedEpisode === state.episodeId && autoRecordFor !== state.episodeId &&
        state.chain.cards.length > 0 && ui.house.houseEnded(moments) && ui.phone.reviewsReady()) {
      autoRecordFor = state.episodeId;   // once per run: going back to the house afterwards stays there
      ui.house.openRecord();
      return;
    }
    if (pendingCue?.reader !== state.reader) pendingCue = null;
    if (pendingCue && !state.homeBusy) {
      const { cue, running, deadline } = pendingCue;
      const observed = cueMomentIndex(cue, moments);
      const finished = !running && cue.kind === "time" &&
        (state.clockMissing || state.cueClockMissing ||
          !moments.some(moment => moment.id === cue.momentId && (moment.awaitingViewer ||
            !moment.ready && moment.lines.some(canObserveLine))));
      if (observed >= 0 || finished || !running && Date.now() >= deadline) {
        pendingCue = null;
        if (observed >= 0 && state.page === "house" && ui.house.goHouse(observed)) return;
        if (!finished && observed < 0) notice("집에서 변경을 확인하지 못했어요.");
      }
    }
    const running = state.page === "house" && Boolean(pendingCue || state.homeBusy || state.pendingClockLines.size);
    $("home").setAttribute("aria-busy", String(running));
    const status = $("home-running");
    const text = running ? "실행 중" : "";
    $("preview-empty").hidden = !(state.serverReplay && state.page === "house" && moments.length === 1);
    if (status.textContent !== text) status.textContent = text;
    const next = REPLAY ? { id: "replay", label: "다음 →" } : pendingCue ? {} : nextCue(moments, index);
    const button = $("next-cue");
    button.disabled = REPLAY ? $("next").disabled : Boolean(!next.id || running || state.reactionPending || state.resetting);
    const label = REPLAY || next.id === "preview-house" ? next.label : running ? "집 상태 확인 중" : next.label ? `다음: ${next.label}` : next.wait ? `대기 · ${next.wait}` : "시연 완료";
    if (button.textContent !== label) button.textContent = label;
  }

  async function advanceCueClock(target, reader, waitForClock) {
    if (!state.clock || target === undefined || clockNow() >= target) return;
    const { signal } = reader;
    const clock = await postClock(target, clockOptions(signal), reader);
    if (state.reader !== reader) return;
    ui.recording.log("presenter", { action: "clock", status: 200, result: clock });
    if (!waitForClock) return;
    await sleep(RAMP_SECONDS * 1000 + 300);
    if (state.reader === reader && clockNow() < target) {
      await readClock();
      if (clockNow() < target) throw new Error("시연 시각을 확인하지 못했어요.");
    }
  }

  async function pressNext() {
    if (REPLAY) return move(1);
    if (pendingCue || state.pendingClockLines.size || state.sharing || state.homeBusy || state.reactionPending || state.resetting) return;
    const moments = ui.house.timeline();
    const cue = nextCue(moments, moments.indexOf(ui.house.currentMoment(moments)));
    if (cue.id === "share") {
      if (!state.config.fixture) return $("files")?.click();
      if (await ui.phone.shareSample()) ui.reasoning.autoAdvance({ cue: true });
      return;
    }
    if (cue.id === "card") {
      ui.phone.openCard();
      ui.reasoning.autoAdvance({ cue: true });
      return;
    }
    if (cue.id === "step" || cue.id === "preview-step") return move(1);
    if (cue.id === "preview-house") return enterHouse();
    if (cue.id === "house") return $("phone-map").onclick();
    if (cue.id === "record") return ui.house.openRecord();
    if (cue.id === "house-step") return ui.house.goHouse(cue.index);
    if (!cue.kind) return;
    const { reader } = state;
    const pending = pendingCue = { reader, cue, running: true, deadline: Date.now() + FOLLOW_UP_MS };
    renderControls();
    try {
      await advanceCueClock(cue.target, reader, cue.kind === "event");
      if (state.reader !== reader || pendingCue !== pending) return;
      if (cue.kind === "event" && !ui.house.timeline().some(({ ready, event }) => ready && event === cue.event)) {
        if (cue.until !== undefined && (clockNow() ?? Date.now()) >= cue.until) {
          throw new Error("손님을 맞이할 시간이 지났어요.");
        }
        if (await presenterAction(cue, { select: false }) === false) pendingCue = null;
      }
    } catch (error) {
      if (state.reader !== reader) return;
      pendingCue = null;
      if (missingRoute(error.status)) state.cueClockMissing = true;
      else notice(error.status ? `시연 시각을 확인하지 못했어요. (${error.status})` : error.message);
    } finally {
      if (state.reader === reader) {
        pending.running = false;
        renderControls();
      }
    }
  }

  function renderControls() {
    const inHouse = state.page === "house";
    const blocked = state.sharing || state.homeBusy || state.resetting;
    for (const id of ["reset-top", "reset-notice"]) {
      $(id).hidden = REPLAY || Boolean(state.serverReplay) || !state.config.reset;
      $(id).disabled = blocked || Boolean(state.reactionPending);
    }
    $("phone-map").disabled = blocked || !canUsePhoneMap();
    const moments = ui.house.timeline();
    const index = RECORDING ? state.replayStep : moments.indexOf(ui.house.currentMoment(moments));
    const available = ({ ready, awaitingViewer }) => ready && !awaitingViewer;
    const previous = moments.slice(0, index).some(available);
    const next = moments.slice(index + 1).some(available);
    const plan = ui.reasoning.reasonStep("plan");
    $("previous").disabled = blocked || (inHouse
      ? Boolean(pendingCue) || !previous && !state.recordRequested && !ui.reasoning.reasonReady(plan)
      : state.step === 0);
    const needsShare = !inHouse && !state.episodeId;
    const waiting = !inHouse && state.episodeId && (!ui.reasoning.canMoveReasonForward() || state.draft);
    const atEnd = inHouse && (state.recordRequested || !next && !ui.house.houseEnded(moments));
    $("presenter-controls").hidden = !inHouse || REPLAY || state.recordVisible;
    const clock = rehearsalControls(state.clock, state.clockMoments, state.clockMissing, REPLAY);
    $("presenter-clock").hidden = !clock.advance;
    $("clock-unavailable").hidden = !inHouse || !(clock.unavailable || state.cueClockMissing);
    // Judgment page: only 이전 / 다음 at the bottom right; 새로 시작 sits at the top right. The drawer keeps the
    // house controls for the house page.
    $("presenter-drawer").hidden = !inHouse || Boolean(state.serverReplay);
    for (const button of $("presenter-controls").querySelectorAll("button")) button.disabled = blocked || Boolean(pendingCue);
    $("next").disabled = blocked || atEnd || waiting || needsShare;
    $("next-share").hidden = !needsShare || state.sharing;
    // Server runs always go on to the house (S5 → "다음: 집 보기"); the path choice stays for fixture recordings.
    $("path-control").hidden = inHouse || REPLAY || !state.config.fixture || Boolean(state.episodeId && !state.draft);
    $("demo-path").value = ui.phone.draftPath();
    $("demo-path").disabled = blocked || !state.config.server;
    document.querySelectorAll("[data-order]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.order === state.order));
      button.disabled = blocked || !state.config.server || REPLAY || Boolean(state.reactionPending);
    });
    for (const id of ["sample", "files"]) {
      if ($(id)) $(id).disabled = blocked || !state.config.server || Boolean(state.serverReplay);
    }
    document.querySelectorAll("[data-page]").forEach((button) => {
      button.disabled = blocked || (button.dataset.page === "house" && !canUsePhoneMap());
    });
    updateCue(moments, index);
  }

  async function resetDemo() {
    if ($("reset-top").hidden || $("reset-top").disabled) return;
    const message = state.config.fixture
      ? "집과 판단 기록을 처음 상태로 돌려요. 녹화는 남아요."
      : state.config.server_reset
        ? "서버의 데모 집을 처음 상태로 돌려요. 테스트 주문·할 일·카드는 지우고, 가구 유형·기기·지난 주문은 남기고, 일정은 지금 기준으로 다시 잡아요. 허브 키와 녹화는 그대로예요."
        : "이 컴퓨터의 Hub와 집 상태를 처음으로 돌려요. 서버의 주문과 판단 기록, 녹화는 남아요.";
    // Ask on the page itself: a browser dialog would cover the stage.
    if (!(resetArmedUntil > Date.now())) {
      resetArmedUntil = Date.now() + RESET_CONFIRM_MS;
      $("reset-status").textContent = `${message} 한 번 더 누르면 시작해요.`;
      for (const id of ["reset-top", "reset-notice"]) $(id).textContent = "한 번 더 눌러 새로 시작";
      setTimeout(() => { if (resetArmedUntil <= Date.now()) disarmReset(); }, RESET_CONFIRM_MS + 50);
      return;
    }
    disarmReset();
    state.resetting = true;
    $("phone-dock").inert = $("right-area").inert = true;
    $("reset-status").textContent = "처음 상태로 돌리는 중이에요…";
    renderControls();
    let reloading = false;
    try {
      if (state.record && !state.recordFinished) {
        ui.recording.log("presenter", { action: "reset" });
        ui.recording.log("finish", { stage: "reset" });
        state.recordFinished = true;
      }
      state.record = null;
      if (state.recordingSaved) {
        const saved = await Promise.race([state.recordingSaved().then(() => true), sleep(15000).then(() => false)]);
        if (!saved) {
          $("reset-status").textContent = "녹화를 아직 저장하지 못했어요. 다시 시도해 주세요.";
          return;
        }
      }
      const { status } = await exchange("/demo/api/reset", { method: "POST" });
      if (status === 204) {
        ui.appPhone?.clearStore();
        location.replace("/demo");
        reloading = true;
        return;
      }
      $("reset-status").textContent = status === 409
        ? "이미 처음 상태로 돌리는 중이에요."
        : "새로 시작하지 못했어요. 다시 시도해 주세요.";
    } catch {
      $("reset-status").textContent = "새로 시작하지 못했어요. 다시 시도해 주세요.";
    } finally {
      if (!reloading) {
        state.resetting = false;
        $("phone-dock").inert = $("right-area").inert = false;
        renderControls();
      }
    }
  }

  function move(delta) {
    if (state.sharing || state.homeBusy || state.resetting || pendingCue) return;
    if (delta > 0 && state.page === "reason" && (!state.episodeId || !ui.reasoning.canMoveReasonForward() || state.draft)) return;
    state.auto = null;
    if (state.page === "house" && state.recordRequested) {
      if (delta < 0) {
        state.recordOpen = state.recordRequested = false;
        ui.house.renderTimeline();
      }
    } else if (state.page === "house") {
      const moments = ui.house.timeline();
      const index = RECORDING ? state.replayStep : moments.indexOf(ui.house.currentMoment(moments));
      const next = delta < 0 ? moments.findLastIndex(({ ready, awaitingViewer }, i) => ready && !awaitingViewer && i < index)
        : moments.findIndex(({ ready, awaitingViewer }, i) => ready && !awaitingViewer && i > index);
      if (next >= 0) ui.house.goHouse(next);
      else if (delta < 0) {
        const plan = ui.reasoning.reasonStep("plan");
        if (ui.reasoning.reasonReady(plan)) showPage("reason", { step: plan });
      } else if (ui.house.houseEnded(moments)) {
        if (RECORDING) ui.recording.applyReplayFrame(state.replay.house.at(-1).frame);
        ui.house.openRecord();
      }
    } else if (state.scenes.reason[state.step].id === "plan" && delta > 0) {
      enterHouse();
    } else {
      if (delta > 0) ui.reasoning.setStep(ui.reasoning.nextReasonStep());
      else {
        const previous = state.scenes.reason.slice(0, state.step).findLastIndex(({ beat }, index) =>
          !beat || ui.reasoning.reasonReady(index));
        ui.reasoning.setStep(previous);
      }
      if (delta > 0) ui.reasoning.autoAdvance();
    }
  }

  function fit() {
    const frame = $("frame");
    state.scale = Math.min(innerWidth / frame.offsetWidth, innerHeight / frame.offsetHeight);
    frame.style.setProperty("--scale", state.scale);
    state.house?.resize();
  }

  function resolveHouseLink() {
    if (!state.houseLink || !state.chain.ready.plan) return;
    const { record } = state.houseLink;
    if (state.runPath === "house" && !ui.house.canEnterHouse()) return;
    state.houseLink = null;
    if (!ui.house.canEnterHouse()) return;
    state.recordLink = record;
    enterHouse();
  }

  function bindControls() {
    $("orders").hidden = !state.config.fixture;
    $("demo-path").onchange = (event) => {
      if (!state.sharing) {
        state.draftPath = event.target.value;
        renderControls();
      }
    };
    $("orders").addEventListener("click", (event) => {
      const button = event.target.closest("[data-order]");
      if (button) ui.phone.chooseOrder(button.dataset.order);
    });
    document.querySelectorAll("[data-page]").forEach((button) => {
      button.onclick = () => {
        notice();
        if (button.dataset.page === "house" && state.page === "reason") {
          if (canUsePhoneMap()) enterHouse();
        }
        else showPage(button.dataset.page);
      };
    });
    $("timeline").addEventListener("click", (event) => {
      const button = event.target.closest("[data-step]");
      if (button && !pendingCue) ui.house.goHouse(Number(button.dataset.step));
    });
    $("presenter-controls").addEventListener("click", (event) => {
      const button = event.target.closest("[data-presenter]");
      if (button) void presenterAction({ name: button.dataset.presenter, event: button.dataset.event });
    });
    $("phone-map").onclick = () => {
      if (state.sharing || state.homeBusy || !canUsePhoneMap()) return;
      state.mapOpen = true;
      $("phone-content").scrollTop = 0;
      document.querySelectorAll(".flight").forEach((clone) => clone.remove());
      if (state.page === "reason") return enterHouse();
      ui.phone.renderPhone();
    };
    $("phone-order").onclick = () => {
      state.mapOpen = false;
      state.recordOpen = false;
      state.draft = false;
      $("phone-content").scrollTop = 0;
      ui.phone.renderPhone();
      renderControls();
    };
    $("phone-content").onclick = (event) => {
      const button = event.target.closest("button[data-reaction]");
      if (button?.dataset.reaction) return ui.phone.react(button.dataset.card, button.dataset.task, button.dataset.reaction);
    };
    $("previous").onclick = () => move(-1);
    $("next").onclick = () => move(1);
    $("next-cue").onclick = pressNext;
    $("stage-steps").onclick = (event) => {
      if (state.sharing || state.homeBusy || state.resetting || pendingCue) return;
      const node = event.target?.closest?.("[data-stage]");
      const id = node?.dataset.stage;
      if (state.recordVisited) {
        if (id === "record" && ui.house.canEnterHouse()) {
          if (RECORDING) ui.recording.reviewRecordedEnding();
          if (state.page !== "house") showPage("house");
          ui.house.openRecord({ refresh: false });
        } else if (id === "hub") {
          state.recordOpen = state.recordRequested = false;
          showPage("house");
        } else {
          const step = id ? ui.reasoning.reasonStep(id) : -1;
          if (step < 0) return;
          showPage("reason", { step });
        }
        return;
      }
      if (id === "hub") {
        if (state.page === "house" && state.recordRequested) move(-1);
        else if (state.page === "reason" && canUsePhoneMap()) enterHouse();
        return;
      }
      const step = id ? ui.reasoning.reasonStep(id) : -1;
      if (step < 0 || !ui.reasoning.reasonReady(step)) return;
      if (!ui.reasoning.logMode() && !node.classList.contains("done")) return;
      showPage("reason", { step });
    };
    $("reset-top").onclick = $("reset-notice").onclick = resetDemo;
    document.addEventListener("keydown", (event) => {
      if (state.resetting || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.repeat ||
        event.target.closest("input, textarea, select, #reset-top, #reset-notice")) return;
      if (event.key.toLowerCase() === "r") {
        location.href = "/demo?recordings";
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        move(-1);
      } else if (event.key === "ArrowRight" || (event.key === " " && !event.target.closest("summary"))) {
        event.preventDefault();
        void pressNext();
      }
    });
    window.addEventListener("resize", fit);
    fit();
  }

  return {
    clockNow, renderControls, enterHouse, showPage, canUsePhoneMap, resolveHouseLink, readClock, moveClockTo,
    bindControls, tickClock, publishedHouseMoments,
  };
}
