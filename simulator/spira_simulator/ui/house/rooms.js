import { ROOM_NAMES } from "./vocabulary.js";

const UTILITY_WIDTH = 1.74;

export const MAIN_ROOMS = {
  entrance: { x: [-6.8, -5.04], z: [-3.975, 3.975] },
  living_room: { x: [-5.04, 1.48], z: [-3.975, 3.975] },
  kitchen: { x: [1.48, 8.58 - UTILITY_WIDTH], z: [-3.975, 3.975] },
};

const SECONDARY_ROOMS = {
  utility: "다용도실",
  laundry: "세탁실",
  dressing_room: "드레스룸",
  bedroom: ROOM_NAMES.bedroom,
  main_bedroom: "안방",
};
const BAY_WIDTH = 3.35;

export function layoutRooms(inventory, entranceLabel) {
  const labels = new Map(inventory.map(({ zone, roomLabel, sceneRoomLabel = roomLabel }) => [zone, sceneRoomLabel]));
  if (entranceLabel) labels.set("entrance", entranceLabel);
  const order = new Set([...Object.keys(MAIN_ROOMS), ...Object.keys(SECONDARY_ROOMS), ...labels.keys()]);
  let edge;
  return new Map([...order].filter(zone => labels.has(zone)).map(zone => {
    const name = labels.get(zone) || (Object.hasOwn(ROOM_NAMES, zone) && ROOM_NAMES[zone]) ||
      (Object.hasOwn(SECONDARY_ROOMS, zone) && SECONDARY_ROOMS[zone]) || "생활 공간";
    const template = Object.hasOwn(MAIN_ROOMS, zone) ? MAIN_ROOMS[zone] : null;
    const left = edge ?? template?.x[0] ?? MAIN_ROOMS.entrance.x[0];
    edge = left + (template ? template.x[1] - template.x[0] : zone === "utility" ? UTILITY_WIDTH : BAY_WIDTH);
    return [zone, {
      name, x: [left, edge], z: MAIN_ROOMS.living_room.z,
      secondary: !template, shift: template ? left - template.x[0] : 0,
    }];
  }));
}

export function roomCenter({ x, z }, height) {
  return [(x[0] + x[1]) / 2, height, (z[0] + z[1]) / 2];
}
