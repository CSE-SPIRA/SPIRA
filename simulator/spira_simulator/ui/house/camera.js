import { roomCenter } from "./rooms.js";

export const HOUSE_CAMERA_TIMING = { move: 400, hold: 1200 };

const closeViews = {
  cleaner: { aim: [.57, .32, .05], offset: [-7, 9, 13], zoom: 2.2 },
  cooktop: { aim: [3.24, 1.14, -2.80], offset: [-.5, 6.5, 10], zoom: 3.05 },
  display: { aim: [-.95, 1.65, -2.55], offset: [1.6, 2.1, 12], zoom: 2.85 },
  oven: { aim: [3.73, .92, -2.42], offset: [-3, 3.2, 11], zoom: 3.65 },
  fridge: { aim: [5.76, 1.26, -2.65], offset: [2, 2.8, 12], zoom: 3.35 },
  light: { aim: [-1.42, 1.96, -.4], offset: [8.6, 9.84, 17.4], zoom: 2.65 },
  smart_plug: { aim: [5.15, 1.23, -3.1], offset: [2, 4, 12], zoom: 3.5 },
  purifier: { aim: [-3.65, .74, -1.98], offset: [2.5, 4.6, 12], zoom: 3.45 },
  styler: { aim: [-5.9, 1.08, .74], offset: [2.5, 3.5, 12], zoom: 3.0 },
  speaker: { aim: [-2.30, .82, -2.98], offset: [1.5, 3.8, 12], zoom: 3.6 },
  air_conditioner: { aim: [.65, 1.98, -3.19], offset: [1.2, 2.5, 12], zoom: 3.15 },
  washer: { aim: [-5.98, .81, -.58], offset: [2.5, 4.6, 12], zoom: 3.25 },
};

function viewFromOffset(aim, offset, zoom) {
  return { aim, eye: aim.map((coordinate, index) => coordinate + offset[index]), zoom };
}

export function secondaryRoomView(room) {
  return viewFromOffset(roomCenter(room, 1.08), [2.8, 6.6, 13], 2.75);
}

export function deviceView(device, room, roomView) {
  const view = Object.hasOwn(closeViews, device.type) && closeViews[device.type];
  if (view && device.offset && !room.secondary) {
    return viewFromOffset(view.aim.map((value, i) => value + device.offset[i]), view.offset, view.zoom);
  }
  if (room.secondary) {
    const [x, , z] = device.anchor;
    const [cx, , cz] = roomCenter(room, 0);
    const aim = [(x + cx) / 2, Math.max(.72, device.anchor[1] * .53), (z + cz) / 2];
    return viewFromOffset(aim, [2.8, 5.6, 13], Math.min(view?.zoom || 2.95, 3.4));
  }
  return roomView;
}

function sameValue(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameValue(a[key], b[key]));
}

export function compareObservations(previous, observation) {
  const { epoch, revision, devices, entrance } = observation;
  const sameWorld = previous !== undefined && previous.epoch === epoch;
  if (sameWorld && revision < previous.revision) return { state: previous, changes: [] };
  const readings = new Map();
  const changes = [];
  if (sameWorld && entrance.length > previous.entranceCount) {
    changes.push({ id: "entrance", room: "entrance", entrance: true });
  }
  for (const { id, room, current, jobId, values } of devices) {
    const before = sameWorld ? previous.readings.get(id) : undefined;
    if (!current) {
      if (before) readings.set(id, before);
      continue;
    }
    if (before) {
      const restarted = values.job_status === "running" && jobId && before.jobId !== jobId;
      const changed = Object.keys(values).some(key =>
        Object.hasOwn(before.values, key) && !sameValue(before.values[key], values[key]));
      if (restarted || changed) changes.push({ id, room });
    }
    readings.set(id, { jobId, values: { ...before?.values, ...values } });
  }
  return { state: { epoch, revision, readings, entranceCount: entrance.length }, changes };
}

export function groupShots(changes) {
  const rooms = new Map();
  for (const change of changes) {
    if (!rooms.has(change.room)) rooms.set(change.room, []);
    rooms.get(change.room).push(change);
  }
  return [...rooms].map(([room, entries]) => ({
    room, entries, device: rooms.size === 1 && entries.length === 1 && !entries[0].entrance ? entries[0].id : undefined,
  }));
}

export function cameraEase(progress) {
  const t = Math.min(1, Math.max(0, progress));
  return t * t * (3 - 2 * t);
}

// An observation keeps its room sequence. A later observation replaces older
// queued entries for the same device, including entries deferred by selection.
export function createCameraQueue() {
  let pending = [], active, phase, until;
  const valid = batches => batches.filter(batch => batch.length);
  return {
    enqueue(changes) {
      if (!changes.length) return;
      const latest = new Set(changes.map(({ id }) => id));
      pending = valid(pending.map(batch => batch.filter(({ id }) => !latest.has(id))));
      pending.push(changes);
      if (active) {
        const [current, ...upcoming] = active;
        active = [current, ...upcoming.flatMap(shot => {
          const entries = shot.entries.filter(({ id }) => !latest.has(id));
          return entries.length ? [{ ...shot, entries }] : [];
        })];
      }
    },
    interrupt() {
      if (active) {
        const latest = new Set(pending.flat().map(({ id }) => id));
        pending = valid([active.flatMap(({ entries }) => entries).filter(({ id }) => !latest.has(id)), ...pending]);
      }
      active = phase = undefined;
    },
    reset() {
      pending = [];
      active = phase = undefined;
    },
    tick(now, { blocked = false, reduced = false } = {}) {
      if (blocked) return;
      const duration = reduced ? 0 : HOUSE_CAMERA_TIMING.move;
      if (phase === "moving" && now >= until) {
        phase = "hold";
        until = now + HOUSE_CAMERA_TIMING.hold;
      }
      if (phase === "hold" && now >= until) {
        active.shift();
        phase = undefined;
        if (!active.length) {
          active = undefined;
          phase = "return";
          until = now + duration;
          return { shot: null, duration };
        }
      }
      if (phase === "return" && now >= until) phase = undefined;
      if (!phase) {
        active ??= pending.length ? groupShots(pending.shift()) : undefined;
        if (active) {
          phase = reduced ? "hold" : "moving";
          until = now + (reduced ? HOUSE_CAMERA_TIMING.hold : duration);
          return { shot: active[0], duration };
        }
      }
    },
    get busy() { return Boolean(phase || pending.length); },
    get moving() { return Boolean(phase); },
  };
}
