import { roomCenter } from "./rooms.js";

export const HOUSE_CAMERA_MOVE = 400;

const closeViews = {
  dishwasher: { aim: [7.96, .66, -2.57], offset: [1.3, 3.2, 12], zoom: 3.65 },
  rice_cooker: { aim: [7.14, 1.62, -2.84], offset: [1.1, 3.2, 12], zoom: 4.1 },
  cleaner: { aim: [.82, .32, -2.59], offset: [-7, 9, 13], zoom: 2.2 },
  cooktop: { aim: [2.29, 1.13, -2.80], offset: [-.5, 6.5, 10], zoom: 3.05 },
  display: { aim: [-.95, 1.65, -2.55], offset: [1.6, 2.1, 12], zoom: 2.85 },
  oven: { aim: [3.73, .92, -2.42], offset: [-3, 3.2, 11], zoom: 3.65 },
  fridge: { aim: [6.10, 1.27, -2.65], offset: [2, 2.8, 12], zoom: 3.35 },
  light: { aim: [-1.42, 1.96, -.4], offset: [8.6, 9.84, 17.4], zoom: 2.65 },
  smart_plug: { aim: [5.15, 1.23, -3.1], offset: [2, 4, 12], zoom: 3.5 },
  purifier: { aim: [-3.65, .74, -1.98], offset: [2.5, 4.6, 12], zoom: 3.45 },
  styler: { aim: [-6.05, 1.14, .74], offset: [2.5, 3.5, 12], zoom: 3.0 },
  speaker: { aim: [-2.30, .82, -2.98], offset: [1.5, 3.8, 12], zoom: 3.6 },
  air_conditioner: { aim: [.90, 2.29, -3.42], offset: [1.2, 2.5, 12], zoom: 3.6 },
  washer: { aim: [-5.98, .81, -.58], offset: [2.5, 4.6, 12], zoom: 3.25 },
};

function viewFromOffset(aim, offset, zoom) {
  return { aim, eye: aim.map((coordinate, index) => coordinate + offset[index]), zoom };
}

export function secondaryRoomView(room) {
  return viewFromOffset(roomCenter(room, 1.08), [2.8, 6.6, 13], 2.75);
}

export function deviceView(device, room) {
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
  const [x, y, z] = device.anchor;
  return viewFromOffset([x, y * .6, z], [2.5, 4.6, 12], 3.25);
}

function sameValue(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameValue(a[key], b[key]));
}

export function compareObservations(previous, observation) {
  const { epoch, revision, devices, entrance, entranceOrder } = observation;
  const sameWorld = previous !== undefined && previous.epoch === epoch;
  if (sameWorld && revision < previous.revision) return { state: previous, changes: [] };
  const readings = new Map();
  const changes = [];
  if (sameWorld && entrance.length > previous.entranceCount) {
    changes.push({ id: "entrance", room: "entrance", entrance: true, order: entranceOrder });
  }
  for (const { id, room, current, jobId, values, order } of devices) {
    const before = sameWorld ? previous.readings.get(id) : undefined;
    if (!current) {
      if (before) readings.set(id, before);
      continue;
    }
    // The journal catches changes that round-trip between two polls.
    const changedInJournal = sameWorld && Number.isFinite(order) &&
      order > (before ? before.order ?? 0 : previous.revision);
    const restarted = before && values.job_status === "running" && jobId && before.jobId !== jobId;
    const changed = before && Object.keys(values).some(key => !sameValue(before.values[key], values[key]));
    if (changedInJournal || restarted || changed) changes.push({ id, room, order });
    readings.set(id, { jobId, order, values: { ...before?.values, ...values } });
  }
  return { state: { epoch, revision, readings, entranceCount: entrance.length },
    changes: changes.sort((a, b) => (a.order ?? 0) - (b.order ?? 0)) };
}

export function cameraEase(progress) {
  const t = Math.min(1, Math.max(0, progress));
  return t * t * (3 - 2 * t);
}

// Map order is first arrival order. Replacing a reading keeps its position.
export function createInsetQueue() {
  const entries = new Map();
  return {
    add(changes) {
      for (const change of changes) {
        if (!entries.has(change.id) && entries.size === 3) entries.delete(entries.keys().next().value);
        entries.set(change.id, change);
      }
    },
    retain(ids) {
      for (const id of entries.keys()) if (!ids.has(id)) entries.delete(id);
    },
    clear() { entries.clear(); },
    values() { return entries.values(); },
  };
}

function cross(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function silhouette(points) {
  const ordered = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const half = order => {
    const chain = [];
    for (const point of order) {
      while (chain.length >= 2 && cross(chain.at(-2), chain.at(-1), point) <= 0) chain.pop();
      chain.push(point);
    }
    return chain.slice(0, -1);
  };
  return [...half(ordered), ...half(ordered.reverse())];
}

export function insetSlots(width, height, points, obstacles) {
  const gap = 12;
  const maxWidth = Math.floor(Math.min(196, width * .27, height * .52));
  const minWidth = Math.min(maxWidth, Math.floor(Math.min(width * .20, 148)));
  const hull = silhouette(points);
  let best = [], bestOverlap = Infinity;
  for (let w = maxWidth; ; w = Math.max(minWidth, w - 12)) {
    const h = Math.floor(w * .55) + 28;
    const candidates = [gap, width - w - gap, Math.round((width - w) / 2)].flatMap(left => {
      const spansColumn = area => left < area.right + gap && left + w > area.left - gap;
      const blocked = obstacles.filter(spansColumn);
      const top = Math.max(gap, ...blocked.filter(area => area.top < height / 2).map(area => area.bottom + gap));
      const bottom = Math.min(height - gap, ...blocked.filter(area => area.top >= height / 2).map(area => area.top - gap));
      return [top, bottom - h].filter((y, i) => y >= top && y + h <= bottom && (!i || y >= top + h + gap))
        .map(y => ({ left, top: y, width: w, height: h }));
    });
    const coverage = ({ left, top }) => {
      let hits = 0;
      for (let row = 0; row < 5; row++) for (let col = 0; col < 8; col++) {
        const point = { x: left + (col + .5) * w / 8, y: top + (row + .5) * h / 5 };
        if (hull.length && hull.every((edge, i) => cross(edge, hull[(i + 1) % hull.length], point) >= 0)) hits++;
      }
      return hits;
    };
    const middle = (width - w) / 2;
    const slots = candidates.map(area => ({ ...area, overlap: coverage(area) }))
      .sort((a, b) => a.overlap - b.overlap || Math.abs(b.left - middle) - Math.abs(a.left - middle)).slice(0, 3);
    const overlap = slots.reduce((sum, slot) => sum + slot.overlap, 0);
    if (slots.length > best.length || (slots.length === best.length && overlap < bestOverlap)) {
      best = slots;
      bestOverlap = overlap;
    }
    if ((best.length === 3 && !bestOverlap) || w === minWidth) return best;
  }
}
