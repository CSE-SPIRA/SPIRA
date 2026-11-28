import { ROOM_NAMES } from "./vocabulary.js";

export const MAIN_ROOMS = {
  entrance: { x: [-6.8, -5.04], z: [-3.975, 3.975] },
  living_room: { x: [-5.04, 1.48], z: [-3.975, 3.975] },
  kitchen: { x: [1.48, 6.8], z: [-3.975, 3.975] },
};

const SECONDARY_ROOMS = {
  utility: "다용도실",
  laundry: "세탁실",
  dressing_room: "드레스룸",
  bedroom: ROOM_NAMES.bedroom,
  main_bedroom: "안방",
};
const BAY_WIDTH = 3.35;
const BAY_DEPTH = 2.55;

export function layoutRooms(inventory, entranceLabel) {
  const labels = new Map(inventory.map(({ zone, roomLabel }) => [zone, roomLabel]));
  if (entranceLabel) labels.set("entrance", entranceLabel);
  const order = new Set([...Object.keys(MAIN_ROOMS), ...Object.keys(SECONDARY_ROOMS), ...labels.keys()]);
  let bay = 0;
  return new Map([...order].filter(zone => labels.has(zone)).map(zone => {
    const name = labels.get(zone) || (Object.hasOwn(ROOM_NAMES, zone) ? ROOM_NAMES[zone] : undefined) ||
      (Object.hasOwn(SECONDARY_ROOMS, zone) ? SECONDARY_ROOMS[zone] : zone);
    if (Object.hasOwn(MAIN_ROOMS, zone)) return [zone, { ...MAIN_ROOMS[zone], name }];
    const left = -6.8 + bay % 4 * BAY_WIDTH;
    const back = 3.975 + Math.floor(bay++ / 4) * BAY_DEPTH;
    return [zone, { name, x: [left, left + BAY_WIDTH], z: [back, back + BAY_DEPTH], secondary: true }];
  }));
}

export function roomCenter({ x, z }, height) {
  return [(x[0] + x[1]) / 2, height, (z[0] + z[1]) / 2];
}
