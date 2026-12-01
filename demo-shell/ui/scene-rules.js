import { fridgeValues } from "./artwork/fridge.js";
import { tvReading, tvValues } from "./artwork/tv.js";
import { displayTime } from "./story-time.js";
import { houseEventTiming, receivedGuestWindows } from "./presenter-cues.js";

const DELIVERED = "package.brought_in";
const EVENTS = { [DELIVERED]: "delivery", guest_arrived: "guests", event_end: "end" };
const WORLD_EVENTS = { package: DELIVERED, presence: "guest_arrived", empty: "event_end" };
const MOTION_TYPES = { cleaner_sweep: "cleaner", light_spread: "light" };
// The house paints these surfaces from their own device markers.
const DISPLAYS = [
  { surface: "tv", device: "display_01" },
  { surface: "fridge_panel", device: "fridge_01" },
];
const time = (at) => Date.parse(at);
const atOrLast = (at) => Number.isFinite(time(at)) ? time(at) : Infinity;
const firstObservedAt = (observed) => observed.reduce((first, { at }) =>
  time(at) < atOrLast(first) ? at : first, "");

export function worldFacts(markers) {
  const facts = [];
  for (const node of markers.querySelectorAll("[data-signal]")) {
    const event = WORLD_EVENTS[node.dataset.signal];
    const at = node.querySelector("time")?.getAttribute("datetime");
    if (event && at) facts.push({ event, at });
  }
  for (const { dataset } of markers.querySelectorAll("[data-device][data-person-at]")) {
    facts.push({ event: "person", at: dataset.personAt, device: dataset.device });
  }
  return facts;
}

export function buildMoments({ chain, actions = {}, relations = {}, guestWindows, published, facts = [], journal,
  tags = [], wording, since }) {
  if (!chain.receipt) return [];
  // Nothing before this plan arrived belongs to it: the World keeps the previous order's guests and readings,
  // and the shared time comes from the phone's own clock, not the story clock.
  const from = Math.max(Number.isFinite(time(since)) ? time(since) : -Infinity, time(chain.receipt.at));
  const inventory = new Map(chain.devices.map((device) => [device.logicalId, device]));
  const tasks = new Map(chain.tasks.map((task) => [task.id, task]));
  const itemTasks = new Map((chain.item_tasks ?? []).map(task => [task.task_id, task]));
  const cardLines = new Map(chain.cards.flatMap((card) => card.lines.map((line) => [line.task_id, line])));
  const lines = new Map();
  const byOperation = new Map();
  for (const change of journal ?? []) {
    if (!change.operation) continue;
    if (!byOperation.has(change.operation)) byOperation.set(change.operation, []);
    byOperation.get(change.operation).push(change);
  }
  for (const id of new Set([...cardLines.keys(), ...Object.keys(relations), ...Object.keys(actions)])) {
    const card = cardLines.get(id);
    const task = tasks.get(id);
    const relation = relations[id];
    const when = card?.when ?? relation?.trigger;
    if (!when?.time && !when?.event) continue;
    const tag = tags.find((row) => row.kind === "line" && row.ref === id &&
      row.text === (task?.line ?? card?.text))?.tag;
    const devices = task?.devices?.length ? task.devices : (actions[id] ?? []).map((action) => action.device);
    const subset = tag?.devices;
    const focus = Array.isArray(subset) && subset.length && subset.every((device) => devices.includes(device))
      ? subset : devices;
    const observed = (relation?.observed ?? []).filter(({ device, at }) =>
      devices.includes(device) && time(at) >= from);
    const changes = journal && [
      ...(relation?.operations ?? []).flatMap(({ operation, device }) => {
        return devices.includes(device) ? (byOperation.get(operation) ?? []).filter(change => change.device === device) : [];
      }),
      // Older World databases lack operation IDs. Require the same device and observed instant.
      ...journal.filter(change => !change.operation && observed.some(({ device, at }) =>
        change.device === device && time(change.at) === time(at))),
    ].filter(({ at }) => time(at) >= from);
    const item = itemTasks.get(id);
    const notice = item?.text || (actions[id] ?? []).find(action => action.cmd === "show_notice")?.value;
    const text = card?.text || task?.line ||
      (typeof notice === "string" ? ["냉장고 안내", item?.item, notice].filter(Boolean).join(" · ") : "");
    lines.set(id, { id, when, devices, focus, tag, observed, changes, match: relation?.match,
      text, state: card?.state });
  }

  const plan = { id: "plan", kind: "plan", at: chain.receipt.at, ready: true, focusDevices: [],
    story: displayTime(chain.receipt.at), ...wording.plan };
  const moments = [];
  const events = new Map();
  function addMoment({ id, kind, at, ready, attached = [], focus = [], state, event,
    observedAt = at, arrival = Infinity, follows, observedDevices = focus, sequence }) {
    const focusDevices = [...new Set([...focus, ...attached.flatMap((line) => line.focus)])];
    const deviceNames = focusDevices.map((device) => inventory.get(device)?.label).filter(Boolean);
    const changedCount = new Set([...observedDevices, ...attached.flatMap(line =>
      (line.changes ?? line.observed).map(({ device }) => device))]).size;
    moments.push({
      id, kind, event, follows, at, ready,
      insetOrders: [...new Set([sequence, ...attached.flatMap(line => line.changes?.map(change => change.sequence) ?? [])]
        .filter(Number.isFinite))],
      planText: [...new Set(attached.map(line => line.text).filter(Boolean))],
      lines: attached, focusDevices, changedCount, story: displayTime(at), state, observedAt, arrival,
      ...wording[kind],
      ...(kind === "line" && deviceNames.length ? { title: deviceNames.join(" · ") } : {}),
    });
  }

  const timed = [...lines.values()].filter(({ when }) => when.time);
  for (const line of timed) {
    const observed = line.observed.filter(({ at }) => time(at) >= time(line.when.time));
    const changes = line.changes?.filter(({ at }) => time(at) >= time(line.when.time));
    const evidence = changes ?? observed;
    addMoment({ id: `line:${line.id}`, kind: "line", at: line.when.time, ready: evidence.length > 0,
      attached: [{ ...line, observed, changes }], state: line.state,
      observedAt: firstObservedAt(evidence) });
  }

  for (const [arrival, fact] of facts.entries()) {
    if (time(fact.at) < from || !Number.isFinite(time(fact.at))) continue;
    if (fact.event === "person") {
      addMoment({ id: `person:${fact.device}:${fact.at}`, kind: "person", at: fact.at, ready: true, event: "person",
        focus: [fact.device], arrival, sequence: fact.sequence });
    } else {
      if (!events.has(fact.event)) events.set(fact.event, []);
      events.get(fact.event).push({ ...fact, arrival });
    }
  }

  const triggers = [...lines.values()].filter(({ when }) => !when.time);
  for (const event of new Set([...Object.keys(EVENTS), ...events.keys(), ...triggers.map((line) => line.when.event)])) {
    const kind = Object.hasOwn(EVENTS, event) ? EVENTS[event] : "line";
    const occurrences = events.get(event) ?? [];
    const waiting = triggers.filter((line) => line.when.event === event);
    const pending = new Set(waiting);
    for (const { at, arrival, sequence } of occurrences) {
      const attached = waiting.filter((line) => time(line.match?.at) === time(at) &&
        (!line.match.event_type || line.match.event_type === event));
      for (const line of attached) pending.delete(line);
      const id = `event:${event}:${time(at)}`;
      const guests = event === "guest_arrived";
      addMoment({ id, event, at, ready: true, kind, attached: guests ? [] : attached, arrival, sequence });
      if (!guests) continue;
      for (const line of attached) {
        const observed = line.observed.filter((reading) => time(reading.at) >= time(at));
        const changes = line.changes?.filter(reading => time(reading.at) >= time(at));
        const evidence = changes ?? observed;
        const observedAt = firstObservedAt(evidence);
        addMoment({ id: `line:${line.id}`, kind: "line", at: observedAt || at, ready: evidence.length > 0,
          attached: [{ ...line, observed, changes }], focus: line.devices, observedDevices: [], follows: id, state: line.state, observedAt });
      }
    }
    if (!occurrences.length || pending.size) {
      let at;
      if (event === "guest_arrived") {
        if (!pending.size) continue;
        const endedAt = events.get("event_end")?.reduce((first, fact) => Math.min(first, time(fact.at)), Infinity);
        const { guest } = houseEventTiming(chain, receivedGuestWindows(relations, guestWindows), published, endedAt);
        if (!guest) continue;
        at = new Date(guest.target).toISOString();
      }
      // An order with no card has no event to end: only the delivery and its own lines wait.
      if (event === "event_end" && !pending.size && !chain.cards.length) continue;
      addMoment({ id: `waiting:${event}`, at, ready: false, kind, attached: [...pending] });
    }
  }

  // Place the delivery prompt first until the World supplies its actual time.
  const timelineTime = ({ id, at }) => id === `waiting:${DELIVERED}` && !events.has(DELIVERED)
    ? -Infinity : atOrLast(at);
  moments.sort((a, b) => (timelineTime(a) - timelineTime(b)) ||
    (atOrLast(a.observedAt) - atOrLast(b.observedAt)) || (a.arrival - b.arrival));
  return [plan, ...moments];
}

function deliveredProps(items, itemTypes, vocabulary, palette) {
  const props = new Map();
  for (const { id, qty } of items) {
    if (!Object.hasOwn(itemTypes, id)) continue;
    for (const { slot, anchor, placement, countPerUnit = 1 } of itemTypes[id].props ?? []) {
      const definition = vocabulary.find(({ id, kind }) => id === slot && kind === "goods");
      if (!definition?.anchors.includes(anchor)) continue;
      const placements = definition.parameters.placement?.enum;
      if (placement && !placements?.includes(placement)) continue;
      const key = JSON.stringify([slot, anchor, placement]);
      const found = props.get(key) ?? { slot, anchor, placement, parameters: definition.parameters, quantity: 0 };
      if (Number.isInteger(qty) && qty > 0) found.quantity += qty * countPerUnit;
      props.set(key, found);
    }
  }
  return [...props.values()].map(({ slot, anchor, placement, parameters, quantity }) => {
    const params = {};
    if (parameters.count?.type === "integer" && quantity > 0) {
      params.count = Math.min(parameters.count.maximum, Math.max(parameters.count.minimum, quantity));
    }
    if (placement) params.placement = placement;
    if (parameters.palette?.enum.includes(palette)) params.palette = palette;
    return { slot, anchor, params };
  });
}

function readingMatches(reading, observed, properties) {
  return reading?.observation === "current" && properties.every((property) =>
    Object.hasOwn(observed.values, property) && Object.hasOwn(reading.values, property) &&
    reading.revisions?.[property] === observed.revisions?.[property] &&
    JSON.stringify(reading.values[property]) === JSON.stringify(observed.values[property]));
}

function displayArtwork(lines, readings, displayReadings, itemTasks, itemTypes) {
  const artwork = {};
  for (const { surface, device } of DISPLAYS) {
    const reading = readings.get(device);
    const displayValue = surface === "tv" ? tvReading : values => values?.show_notice;
    const content = displayValue(reading?.values);
    if (!content || (displayReadings !== undefined &&
      JSON.stringify(displayValue(displayReadings?.get(device))) !== JSON.stringify(content))) continue;
    const command = surface === "tv" ? content.command : "show_notice";
    let latest;
    for (const line of lines) {
      for (const observed of line.observed) {
        if (observed.device === device && observed.cmd === command && readingMatches(reading, observed, [command]) &&
          (!latest || time(observed.at) >= latest.at)) {
          latest = { line, at: time(observed.at) };
        }
      }
    }
    if (!latest) continue;
    const { line } = latest;
    if (surface === "tv") {
      artwork.tv = tvValues(content.template, line.tag, content.daylight);
    } else {
      const relation = itemTasks.find(({ task_id, text }) => task_id === line.id && text === content);
      const icon = relation && Object.hasOwn(itemTypes, relation.item) ? itemTypes[relation.item].icon : undefined;
      artwork.fridge_panel = fridgeValues(icon);
    }
  }
  return Object.keys(artwork).length ? artwork : undefined;
}

export function momentScene(moment, {
  moments, items, itemTasks, itemTypes, vocabulary, snapshot, displayReadings, devices,
  showArtwork = true, canPlay = () => true,
}) {
  if (!moment?.ready || (moment.kind === "plan" || moment.kind === "end")) return null;
  const readings = new Map((snapshot?.devices ?? []).map((device) => [device.logical_id, device]));
  const through = moments.filter(({ ready, at }) => ready && time(at) <= time(moment.at));
  const arrivedLines = through.flatMap(({ lines }) => lines ?? []);
  const balloonPalettes = vocabulary.find(({ id }) => id === "balloon")?.parameters.palette.enum ?? [];
  const palette = arrivedLines.findLast((line) => line.observed.length && balloonPalettes.includes(line.tag?.palette))?.tag.palette;
  const delivered = through.some(({ kind }) => kind === "delivery");
  const slots = delivered ? deliveredProps(items, itemTypes, vocabulary, palette) : [];

  const motions = [];
  for (const line of moment.lines) {
    const preset = line.tag?.motion;
    if (!canPlay(line.id) || !Object.hasOwn(MOTION_TYPES, preset)) continue;
    const slot = vocabulary.find(({ id, kind }) => id === preset && kind === "motion");
    const device = devices.find(({ logicalId, type }) => type === MOTION_TYPES[preset] && line.focus.includes(logicalId));
    const reading = device && readings.get(device.logicalId);
    const anchor = slot?.anchors.find((id) => id === device?.logicalId || id === device?.room);
    const properties = preset === "cleaner_sweep" ? ["job_status"] : ["color"];
    if (anchor && line.observed.some((observed) => observed.device === device.logicalId &&
      readingMatches(reading, observed, properties) &&
      (preset !== "cleaner_sweep" || reading.values.job_status === "running"))) {
      motions.push(line.id);
      slots.push({ slot: preset, anchor, params: {} });
    }
  }

  const artwork = showArtwork ? displayArtwork(arrivedLines, readings, displayReadings, itemTasks, itemTypes) : undefined;
  return { scene: { moment: moment.id, slots }, artwork, motions };
}

export function sendScene(house, validateScene, scene, onApplied) {
  const validation = validateScene(scene);
  if (!validation.ok) {
    console.warn("House scene rejected", scene.moment, validation.reasons);
    return false;
  }
  const result = house.setScene(scene);
  if (!result.ok) {
    console.warn("House scene rejected", scene.moment, result.reasons);
    return false;
  }
  onApplied?.(scene);
  return true;
}
