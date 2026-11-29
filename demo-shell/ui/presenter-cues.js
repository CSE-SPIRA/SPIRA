import { displayTime } from "./story-time.js";

const HOME_CUES = {
  "package.brought_in": { name: "delivery", label: "택배 들이기" },
  guest_arrived: { name: "guests_arrive", label: "손님 맞이" },
  event_end: { name: "event_end", label: "일정 끝내기" },
};
const GUEST_ACTION_LEAD_MS = 5000;

const clockLabel = (at) => displayTime(at).split(" ").at(-1);
const NO_EFFECT = new Set(["off", "failed", "blocked", "unknown", "held", "stopped", "cancelled", "dropped"]);
export const canObserveLine = ({ state }) => !NO_EFFECT.has(state);

export function receivedGuestWindows(relations = {}, windows) {
  return {
    ...Object.fromEntries(Object.entries(relations).flatMap(([id, { trigger }]) =>
      trigger?.event === "guest_arrived" && trigger.window ? [[id, trigger.window]] : [])),
    ...windows,
  };
}

const eventTime = (moments, type) => moments.filter(({ event }) => event === type)
  .map(({ at }) => Date.parse(at)).find(Number.isFinite);

function calendarEnd({ card_id, starts_at }, { intents, evidence }) {
  const link = intents.find(({ cardId }) => cardId === card_id);
  const event = evidence.calendar.find(({ id }) => id === link?.calendarEvent);
  if (!event?.start || !event.end) return NaN;
  const day = "2000-01-01T";
  const duration = Date.parse(day + event.end + "Z") - Date.parse(day + event.start + "Z");
  return Date.parse(starts_at) + (duration < 0 ? duration + 86400000 : duration);
}

export function houseEventTiming(chain, guestWindows, published = [], observedEnd) {
  const schedules = chain.cards.map((card) => {
    const windows = card.lines.filter(({ when }) => when?.event === "guest_arrived")
      .map(({ task_id }) => ({ from: Date.parse(guestWindows[task_id]?.from), to: Date.parse(guestWindows[task_id]?.to) }))
      .filter(({ from, to }) => Number.isFinite(from) && Number.isFinite(to) && from < to);
    const calendar = calendarEnd(card, chain);
    const end = Math.min(Number.isFinite(calendar) ? calendar : Infinity, windows[0]?.to ?? Infinity);
    return { windows, end };
  });
  const publishedEnds = published.filter(({ event }) => event === "event_end")
    .map(({ at }) => Date.parse(at)).filter(Number.isFinite);
  const ends = publishedEnds.length ? publishedEnds : schedules.map(({ end }) => end).filter(Number.isFinite);
  const endTarget = ends.sort((a, b) => b - a)[0];
  const windows = schedules.flatMap(({ windows, end }) => windows.map(({ from, to }) => ({
    from, until: Math.min(to, end, endTarget ?? Infinity, observedEnd ?? Infinity),
  }))).filter(({ from, until }) => from < until).sort((a, b) => a.from - b.from);
  const guestAt = eventTime(published, "guest_arrived");
  const window = windows.find(({ from, until }) => from <= guestAt && guestAt < until) ?? windows[0];
  if (!window) return { endTarget };
  const { from, until } = window;
  // Leave time for the clock ramp to settle and the Simulator to receive the action.
  const target = Math.max(from, Math.min(guestAt ?? from, until - GUEST_ACTION_LEAD_MS));
  return { endTarget, guest: { target, until } };
}

export function buildPresenterCues({ path, chain, timeline = [], published = [], guestWindows = {}, clock }) {
  const cues = [{ id: "share", label: "공유" }, { id: "card", label: "준비 카드" }];
  if (path !== "house") return cues;
  cues.push({ id: "house", label: "집 보기" });
  const moments = [];
  const addEvent = (event, { at, target, until, label = HOME_CUES[event].label } = {}) => {
    moments.push({ id: event, kind: "event", event, ...HOME_CUES[event], label, at, target, until });
  };
  addEvent("package.brought_in", { at: eventTime(published, "package.brought_in") ?? -Infinity });

  if (clock) {
    const timed = new Map();
    for (const { id, at, lines, ready } of timeline) {
      if (!lines?.some((line) => line.when.time && (ready || canObserveLine(line)))) continue;
      const time = Date.parse(at);
      if (!Number.isFinite(time)) continue;
      if (!timed.has(time)) timed.set(time, { id: `time:${time}`, kind: "time", at: time,
        target: time, label: clockLabel(time), momentIds: [] });
      timed.get(time).momentIds.push(id);
    }
    moments.push(...timed.values());
  }

  const observed = timeline.filter(({ ready }) => ready);
  const observedGuest = Date.parse(observed.findLast(({ event }) => event === "guest_arrived")?.at);
  const observedEnd = eventTime(observed, "event_end");
  const { endTarget, guest } = houseEventTiming(chain, guestWindows, clock ? published : [], observedEnd);
  if (Number.isFinite(observedGuest)) {
    addEvent("guest_arrived", { at: observedGuest, label: "손님 도착" });
  } else if (guest) {
    addEvent("guest_arrived", { at: guest.target, ...guest });
  }

  if (endTarget !== undefined || observedEnd !== undefined) {
    addEvent("event_end", { at: observedEnd ?? endTarget, target: endTarget,
      label: clock && endTarget !== undefined ? `${clockLabel(endTarget)} 일정 끝내기` : "일정 끝내기" });
  }
  cues.push(...moments.sort((a, b) => a.at - b.at));
  if (cues.some(({ id }) => id === "event_end")) cues.push({ id: "record", label: "7 기록" });
  return cues;
}
