import { DEVICE_NAMES } from "./vocabulary.js";

const EXTRA_NAMES = { washer: "세탁기", dishwasher: "식기세척기", rice_cooker: "밥솥" };

// Fallback names and locations for the look library and recordings without inventory.
export const HOUSE_DEVICES = {
  cleaner_01: { label: DEVICE_NAMES.cleaner, room: "living_room" },
  light_01: { label: "거실 조명", room: "living_room" },
  display_01: { label: DEVICE_NAMES.display, room: "living_room" },
  cooktop_01: { label: DEVICE_NAMES.cooktop, room: "kitchen" },
  oven_01: { label: DEVICE_NAMES.oven, room: "kitchen" },
  fridge_01: { label: DEVICE_NAMES.fridge, room: "kitchen" },
  plug_kettle: { label: "전기포트 플러그", room: "kitchen" },
  purifier_01: { label: DEVICE_NAMES.purifier, room: "living_room" },
  styler_01: { label: DEVICE_NAMES.styler, room: "entrance" },
};

// Positions are label anchors. The detailed models were built at their legacy
// anchors and translate from there when a type is placed in a different zone.
export const DEVICE_MODELS = {
  cleaner: { id: "cleaner_01", zone: "living_room", anchor: [.82, .52, -2.50],
    entrance: [-5.75, .52, 2.70], kitchen: [5.9, .52, .10] },
  light: { id: "light_01", zone: "living_room", anchor: [-1.42, 2.51, -.23],
    entrance: [-5.75, 2.51, -.40], kitchen: [3.8, 2.51, -.70] },
  display: { id: "display_01", zone: "living_room", anchor: [-.70, 2.17, -3.41],
    entrance: [-5.65, 2.17, 1.94], kitchen: [3.75, 2.37, -3.40] },
  cooktop: { id: "cooktop_01", zone: "kitchen", anchor: [2.28, 1.43, -2.79],
    entrance: [-5.75, .99, 2.13], living_room: [.50, .41, -.95] },
  oven: { id: "oven_01", zone: "kitchen", anchor: [2.25, 1.00, -2.40],
    entrance: [-5.76, 1.00, 3.05], living_room: [-3.3, 1.00, -2.55] },
  fridge: { id: "fridge_01", zone: "kitchen", anchor: [7.74, 2.14, -2.55],
    entrance: [-6.13, 2.14, .20], living_room: [-4.1, 2.14, -1.65] },
  smart_plug: { id: "plug_kettle", zone: "kitchen", anchor: [4.68, 1.72, -3.00],
    entrance: [-5.70, 1.32, 2.10], living_room: [-1.7, 1.22, .65] },
  purifier: { id: "purifier_01", zone: "living_room", anchor: [-3.95, .84, -2.16],
    entrance: [-5.70, .84, 1.15], kitchen: [6.1, .84, -1.10] },
  styler: { id: "styler_01", zone: "entrance", anchor: [-6.21, 2.14, -1.10],
    living_room: [-4.55, 2.14, .88], kitchen: [2.0, 2.14, -.88] },
  speaker: { id: "speaker_01", zone: "living_room", anchor: [-1.34, .94, -2.99],
    entrance: [-5.80, 1.53, 1.98], kitchen: [4.60, 1.86, -3.10] },
  air_conditioner: { id: "aircon_01", zone: "living_room", anchor: [.90, 2.62, -3.50],
    entrance: [-5.75, 2.62, -3.35], kitchen: [5.15, 2.62, -3.50] },
  dishwasher: { id: "dishwasher_01", zone: "kitchen", anchor: [5.98, 1.10, -2.57],
    living_room: [-4.64, 1.10, -.28], entrance: [-6.0, 1.10, -.65] },
  rice_cooker: { id: "rice_cooker_01", zone: "kitchen", anchor: [3.56, 1.67, -2.89],
    living_room: [-1.73, 1.67, .55], entrance: [-5.8, 1.67, 1.92] },
  washer: { id: "washer_01", zone: "entrance", anchor: [-6.17, 1.26, -.30],
    living_room: [-4.26, 1.26, -1.25], kitchen: [9.13, 1.26, -2.68] },
};

export const LEGACY_ANCHORS = Object.fromEntries(
  Object.values(DEVICE_MODELS).map(({ id, anchor }) => [id, anchor]));
const legacyTypes = new Map(Object.entries(DEVICE_MODELS).map(([type, { id }]) => [id, type]));
const markerColumns = {
  entrance: [-6.20, -5.43],
  living_room: [-4.55, -3.40, -.20, 1.08],
  kitchen: [1.85, 2.65, 5.73, 6.40],
};

const secondaryPositions = {
  washer: [.87, 1.56], styler: [.70, .85], purifier: [.73, 1.13],
  light: [1.65, 1.2], air_conditioner: [1.65, .29],
};

export function deviceFromMarker({ device: id, deviceType, deviceName, sceneZone, roomLabel }) {
  const type = deviceType || legacyTypes.get(id);
  const model = Object.hasOwn(DEVICE_MODELS, type) ? DEVICE_MODELS[type] : undefined;
  const typeName = Object.hasOwn(DEVICE_NAMES, type) ? DEVICE_NAMES[type] : EXTRA_NAMES[type];
  const name = model ? deviceName : /[가-힣]/.test(deviceName ?? "") ? deviceName : undefined;
  return {
    id, type, roomLabel,
    name: name || HOUSE_DEVICES[id]?.label || typeName || "가전 기기",
    zone: sceneZone || model?.zone || "living_room",
  };
}

export function placeDevices(inventory, rooms) {
  const primary = new Map();
  for (const device of inventory) {
    if (!Object.hasOwn(DEVICE_MODELS, device.type)) continue;
    const model = DEVICE_MODELS[device.type];
    if (!primary.has(device.type) || (device.id === model.id && device.zone === model.zone)) {
      primary.set(device.type, device);
    }
  }
  const markerCounts = new Map();
  return inventory.map(device => {
    const { id, type, zone } = device;
    const room = rooms.get(zone);
    if (primary.get(type) === device) {
      const model = DEVICE_MODELS[type];
      const [x, z] = Object.hasOwn(secondaryPositions, type) ? secondaryPositions[type] : [1.65, .88];
      const [ax, ay, az] = model[zone] ?? model.anchor;
      const anchor = room.secondary
        ? [room.x[0] + x, model.anchor[1], room.z[0] + z]
        : [ax + room.shift, ay, az];
      return { ...device, anchor, referenceId: model.id, offset: anchor.map((value, i) => value - model.anchor[i]) };
    }
    const columns = room.secondary ? room.x.map((x, i) => x + (i ? -.55 : .55)) : markerColumns[zone].map(x => x + room.shift);
    const index = markerCounts.get(zone) ?? 0;
    markerCounts.set(zone, index + 1);
    const row = Math.floor(index / columns.length);
    return { ...device, anchor: [columns[index % columns.length], .78, room.z[1] - .65 - (room.secondary ? 1.5 : 2.4) * row / (row + 2)] };
  });
}
