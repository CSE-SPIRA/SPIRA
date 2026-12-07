import { roomCenter } from "./rooms.js";

export const HOUSE_CAMERA_MOVE = 400;

const closeViews = {
  dishwasher: { aim: [4.725, .55, -2.57], offset: [1.3, 3.2, 12], zoom: 3.65 },
  rice_cooker: { aim: [3.51, .43, -2.64], offset: [.3, 1.6, 12], zoom: 4.1 },
  cleaner: { aim: [.82, .32, -2.59], offset: [-7, 9, 13], zoom: 2.2 },
  cooktop: { aim: [2.29, 1.13, -2.80], offset: [-.5, 6.5, 10], zoom: 3.05 },
  display: { aim: [-.95, 1.65, -2.55], offset: [1.6, 2.1, 12], zoom: 2.85 },
  oven: { aim: [2.24, .92, -2.42], offset: [-3, 3.2, 11], zoom: 3.65 },
  fridge: { aim: [5.86, 1.27, -2.65], offset: [2, 2.8, 12], zoom: 3.35 },
  light: { aim: [-1.42, 1.96, -.4], offset: [8.6, 9.84, 17.4], zoom: 2.65 },
  smart_plug: { aim: [3.35, 1.30, -3.15], offset: [2, 4, 12], zoom: 3.5 },
  plug_living: { aim: [-.55, .70, -3.03], offset: [0, .24, .29], zoom: 7 },
  plug_coffee: { aim: [4.17, 1.33, -3.34], offset: [1.2, 3.5, 10], zoom: 7 },
  purifier: { aim: [-4.15, .74, 3.08], offset: [2.5, 4.6, 12], zoom: 3.45 },
  styler: { aim: [-6.10, 1.14, -1.36], offset: [2.5, 3.5, 12], zoom: 3.0 },
  speaker: { aim: [-1.38, 1.10, -2.93], offset: [1.5, 3.8, 12], zoom: 3.6 },
  air_conditioner: { aim: [.90, 2.29, -3.42], offset: [1.2, 2.5, 12], zoom: 3.6 },
  boiler: { aim: [7.71, 2.05, -3.57], offset: [.55, 1.3, 12], zoom: 6.25 },
  washer: { aim: [-5.98, .81, -.58], offset: [2.5, 4.6, 12], zoom: 3.25 },
};

function viewFromOffset(aim, offset, zoom) {
  return { aim, eye: aim.map((coordinate, index) => coordinate + offset[index]), zoom };
}

export function secondaryRoomView(room, zone) {
  if (zone === "utility") {
    const [x] = roomCenter(room, 0);
    return viewFromOffset([x, 1.38, room.z[0] + .95], [2.4, 4.6, 12], 3.25);
  }
  return viewFromOffset(roomCenter(room, 1.08), [2.8, 6.6, 13], 2.75);
}

export function deviceView(device, room) {
  const modelKey = device.modelKey ?? device.type;
  const view = Object.hasOwn(closeViews, modelKey) && closeViews[modelKey];
  if (view && device.offset && (!room.secondary || device.type === "boiler")) {
    const sideWall = device.zone === "entrance" && ["styler", "boiler"].includes(device.type);
    const offset = sideWall ? [12, 3.5, 2.5] : view.offset;
    return viewFromOffset(view.aim.map((value, i) => value + device.offset[i]), offset, view.zoom);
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
  for (const { id, room, current, jobId, values, order, content, transition } of devices) {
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
    if (changedInJournal || restarted || changed) {
      const exact = changedInJournal && transition;
      changes.push({ id, room, order, before: exact ? exact.before : before?.content,
        after: exact ? exact.after || content : content,
        beforeKelvin: exact?.beforeKelvin ?? before?.values.color?.kelvin,
        afterKelvin: values.color?.kelvin });
    }
    readings.set(id, { jobId, order, content, values: { ...before?.values, ...values } });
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

export const INSET_CAPTION_HEIGHT = 54;
const INSET_GAP = 12;

function clearBands(left, width, height, obstacles) {
  const gap = INSET_GAP;
  const blocked = obstacles.filter(area => left < area.right + gap && left + width > area.left - gap)
    .sort((a, b) => a.top - b.top);
  const bands = [];
  let top = gap;
  for (const area of blocked) {
    if (area.top - gap > top) bands.push({ top, bottom: Math.min(height - gap, area.top - gap) });
    top = Math.max(top, area.bottom + gap);
  }
  bands.push({ top, bottom: height - gap });
  return bands;
}

function intersectsHull(slot, hull, bounds) {
  const gap = INSET_GAP;
  const left = slot.left - gap, right = slot.left + slot.width + gap;
  const top = slot.top - gap, bottom = slot.top + slot.height + gap;
  if (!hull.length || right <= bounds.left || left >= bounds.right ||
      bottom <= bounds.top || top >= bounds.bottom) return false;
  const corners = [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];
  return hull.every((edge, index) => corners.some(point => cross(edge, hull[(index + 1) % hull.length], point) > 0));
}

function columnOverlap(hull, innerEdge, leftSide) {
  // Clip the footprint at the inner edge of the side column and measure the area inside it.
  const inside = point => leftSide ? point.x <= innerEdge : point.x >= innerEdge;
  const clipped = hull.flatMap((point, index) => {
    const next = hull[(index + 1) % hull.length];
    const a = inside(point), b = inside(next);
    if (a === b) return a ? [point] : [];
    const edge = { x: innerEdge, y: point.y + (next.y - point.y) * (innerEdge - point.x) / (next.x - point.x) };
    return a ? [point, edge] : [edge];
  });
  return Math.abs(clipped.reduce((area, point, index) => {
    const next = clipped[(index + 1) % clipped.length];
    return area + point.x * next.y - point.y * next.x;
  }, 0)) / 2;
}

export function insetLayout(width, height, points, obstacles, count, cardsOnRight = false) {
  const centered = { slots: [], scale: 1, shift: 0 };
  if (!count || width * .30 < 24) return centered;
  const gap = INSET_GAP;
  const hull = silhouette(points);
  const bounds = {
    left: Math.min(...hull.map(point => point.x)), right: Math.max(...hull.map(point => point.x)),
    top: Math.min(...hull.map(point => point.y)), bottom: Math.max(...hull.map(point => point.y)),
  };
  const maxWidth = Math.floor(Math.min(300, width * .30));
  const minWidth = Math.min(72, maxWidth);
  let best = centered;

  for (let w = maxWidth; ; w = Math.max(minWidth, w - 12)) {
    const h = Math.round(w / 2) + INSET_CAPTION_HEIGHT + 6;
    const columns = [gap, width - w - gap].map((left, index) => ({
      left, leftSide: index === 0, bands: clearBands(left, w, height, obstacles),
    })).filter(column => !cardsOnRight || !column.leftSide);
    const corners = columns.flatMap(({ left, bands }) => {
      const slots = bands.flatMap(({ top, bottom }) => {
        if (bottom - top < h) return [];
        return [top, bottom - h].map(y => ({ left, top: y, width: w, height: h }));
      }).filter(slot => !intersectsHull(slot, hull, bounds));
      const first = slots[0], last = slots.at(-1);
      if (!first) return [];
      return last.top - first.top >= h + gap ? [first, last] : [first];
    });

    if (!cardsOnRight && corners.length >= count) return { ...centered, slots: corners.slice(0, 3) };
    if (corners.length > best.slots.length) best = { ...centered, slots: corners };

    const stackCount = cardsOnRight ? count : 3;
    const stackHeight = stackCount * h + (stackCount - 1) * gap;
    const preferred = columns.flatMap(column => column.bands
      .filter(({ top, bottom }) => bottom - top >= stackHeight)
      .map(band => ({
        ...column, ...band,
        overlap: columnOverlap(hull, column.leftSide ? column.left + w : column.left, column.leftSide),
      })))
      .sort((a, b) => cardsOnRight && count === 1 ? a.top - b.top
        : a.overlap - b.overlap || (b.bottom - b.top) - (a.bottom - a.top))[0];
    if (preferred) {
      const { left, leftSide, top, bottom } = preferred;
      const stackTop = cardsOnRight ? top : Math.round((top + bottom - stackHeight) / 2);
      const slots = Array.from({ length: stackCount }, (_, i) => ({
        left, top: stackTop + i * (h + gap), width: w, height: h,
      }));
      if (!hull.length) return { ...centered, slots };
      const houseLeft = leftSide ? left + w + gap : gap;
      const houseRight = leftSide ? width - gap : left - gap;
      const houseWidth = bounds.right - bounds.left;
      const scale = Math.min(1, (houseRight - houseLeft) / houseWidth);
      const half = houseWidth * scale / 2;
      const center = (bounds.left + bounds.right) / 2;
      const target = Math.max(houseLeft + half, Math.min(center, houseRight - half));
      return { slots, scale, shift: target - center };
    }
    if (w === minWidth) return best;
  }
}
