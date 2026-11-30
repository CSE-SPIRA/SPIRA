import * as THREE from "./vendor/three.module.min.js";
import { guestPlaces, guestTracks } from "./scene.js";
import { applyMotionFrame, disposeSlot, guestLooks, motionPresets, slotBuilders } from "./slots.js";

const actionPlaces = {
  light_01: [-1.70, .075, -1.55, .4],
  display_01: [-.68, .075, -2.56, Math.PI],
  cleaner_01: [.44, .075, -1.80, 2.6],
  purifier_01: [-4.67, .075, 2.28, .34],
  speaker_01: [-2.55, .075, -2.44, Math.PI],
  aircon_01: [.65, .075, -2.85, Math.PI],
  styler_01: [-5.42, .075, -1.12, -1.87],
  cooktop_01: [2.27, .075, -2.11, Math.PI],
  oven_01: [3.73, .075, -1.93, Math.PI],
  fridge_01: [5.29, .075, -1.96, Math.PI],
  plug_kettle: [3.98, .075, -2.10, Math.PI],
};
export const PERSON_ACTION_MS = 6000;
export const GUEST_WALK_MS = motionPresets.guests_enter.duration * 1000;

export function createHousePeople(invalidate) {
  const layer = new THREE.Group();
  layer.name = "house_people";
  const guests = new THREE.Group();
  guests.name = "house_guests";
  layer.add(guests);
  const actions = new Map();
  let looks = [], currentArrival, tracks = [], walkStartedAt = 0, departing = false;

  function dress(stand, slot, options, sceneLook) {
    if (stand.children.length) disposeSlot(stand.children[0]);
    stand.add(slotBuilders[slot]({ ...options, ...sceneLook?.params }));
  }

  function dressGuests(entering) {
    const guestStyles = looks.filter(({ slot, anchor }) =>
      slot === "guest_child" && (anchor === "living_room" || (entering && anchor === "entrance")));
    guests.children.forEach((stand, index) => {
      const look = guestStyles.length ? guestStyles[index % guestStyles.length] : undefined;
      dress(stand, "guest_child", guestLooks[index % guestLooks.length], look);
    });
  }

  function dressAction(stand, kind, zone) {
    dress(stand, kind, {}, zone === "living_room" &&
      looks.find(({ slot, anchor }) => slot === kind && anchor === zone));
  }

  function setLooks(next) {
    if (JSON.stringify(looks) === JSON.stringify(next)) return;
    looks = next;
    dressGuests(tracks.length > 0 && !departing);
    for (const { stand, kind, place } of actions.values()) dressAction(stand, kind, place.zone);
    invalidate();
  }

  function setGuests(arrival, count, now, leaving = false) {
    if (!arrival) count = 0;
    if (arrival === currentArrival && count === guests.children.length && leaving === departing) return;
    currentArrival = arrival;
    departing = leaving;
    for (const stand of [...guests.children]) {
      disposeSlot(stand.children[0]);
      stand.removeFromParent();
    }
    tracks = [];
    if (arrival) {
      for (let index = 0; index < count; index++) {
        const stand = new THREE.Group();
        const [x, y, z] = guestPlaces[index % guestPlaces.length];
        const row = Math.floor(index / guestPlaces.length);
        stand.position.set(x + row % 3 * .40, y, z + row * .32);
        stand.rotation.y = [.37, .10, .65][index % guestPlaces.length];
        guests.add(stand);
      }
      tracks = guestTracks(guests.children, departing);
      walkStartedAt = now;
      dressGuests(!departing);
    }
    invalidate();
  }

  function setActions(observed) {
    for (const [id, action] of actions) {
      const change = observed.get(id);
      if (change?.at === action.at && change.place === action.place &&
          (change.kind === "child") === (action.kind === "child")) continue;
      clearTimeout(action.timer);
      disposeSlot(action.stand.children[0]);
      action.stand.removeFromParent();
      actions.delete(id);
      invalidate();
    }
    for (const [id, { at, kind: figure, place }] of observed) {
      if (actions.has(id) || !place) continue;
      const kind = figure === "child" ? "child" : "adult";
      const stand = new THREE.Group();
      stand.name = `house_person_${id}`;
      const [x, , z] = place.anchor;
      const reference = actionPlaces[place.referenceId];
      const [px, y, pz, yaw] = reference
        ? [reference[0] + place.offset[0], reference[1], reference[2] + place.offset[2], reference[3]]
        : [x + .26, .075, z + .38, Math.PI];
      stand.position.set(px, y, pz);
      stand.rotation.y = yaw;
      dressAction(stand, kind, place.zone);
      layer.add(stand);
      const timer = setTimeout(() => {
        stand.visible = false;
        invalidate();
      }, PERSON_ACTION_MS);
      actions.set(id, { stand, kind, at, place, timer });
      invalidate();
    }
  }

  function draw(now, reducedMotion) {
    const preset = motionPresets.guests_enter;
    if (tracks.length) {
      const elapsed = reducedMotion ? preset.duration : Math.max(0, now - walkStartedAt) / 1000;
      applyMotionFrame(preset.sample(elapsed, { tracks }));
      if (elapsed >= preset.duration) {
        if (departing) {
          setGuests(undefined, 0, now);
          return true;
        }
        tracks = [];
        if (looks.some(({ slot, anchor }) => slot === "guest_child" && anchor === "entrance")) dressGuests(false);
      }
      return true;
    }
    return false;
  }

  function guestCenter() {
    if (!guests.children.length) return;
    return guests.children.reduce((center, stand) => center.add(stand.position), new THREE.Vector3())
      .divideScalar(guests.children.length);
  }

  return { layer, setGuests, setActions, setLooks, draw, guestCenter };
}
