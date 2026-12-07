import * as THREE from "./vendor/three.module.min.js";
import { airconState, courseState, purifierState, running, shortDisplayText, speakerState } from "./appliance-state.js";
import { cameraEase, compareObservations, createInsetQueue, deviceView, HOUSE_CAMERA_MOVE, INSET_CAPTION_HEIGHT, insetLayout, secondaryRoomView } from "./camera.js";
import { layoutRooms, MAIN_ROOMS, roomCenter } from "./rooms.js";
import { ROOM_NAMES } from "./vocabulary.js";
import { createCeilingCove } from "./ceiling-cove.js";
import { DEVICE_MODELS, LEGACY_ANCHORS, deviceFromMarker, placeDevices } from "./devices.js";
import { createCleanerBody, roundedGeometry } from "./geometry.js";
import { createHousePeople, GUEST_WALK_MS } from "./people.js";
import { createPersonPanel, keepSpaceForButton, optimisticReading } from "./person-actions.js";
import { createSceneLayer, guestPlaces, validateScene } from "./scene.js?v=room-layout";
import { motionPresets } from "./slots.js";
import { fridgeIconArt, fridgeIconGlyph, fridgeNoticeFood, fridgeNoticeLabel } from "./fridge-notice.js";
import { renderTv, tvReading, tvValues } from "./artwork/tv.js";

export { validateScene };
export { personActionClient } from "./person-actions.js";

export const TV_SCENES = { kids_party: "어린이 파티", party: "파티", calm: "차분한 분위기", cinema: "영화" };
const OVERVIEW = { eye: [8.5, 10.6, 17.4], aim: [1.50, 0.76, 0], zoom: 1 };
// Inset widths are in scene units. Bring low control panels in front of the standing resident.
const CONTROL_PANEL_EYE = [0, .06, .26];
const INSET_VIEWS = {
  air_conditioner: { anchor: "aircon_display", width: .96 },
  boiler: { anchor: "boiler_display", height: 1.30, eyeOffset: [.55, 1.3, 12], aimOffset: [.055, -.012, -.108] },
  cleaner: { anchor: "cleaner_body", width: 1.45, eyeOffset: [3, 7, .35], aimOffset: [0, .14, 0] },
  cooktop: { anchor: "cooktop_lock", width: 3.10, eyeOffset: [-3, 6.5, 10], aimOffset: [0, 0, -.27] },
  dishwasher: { anchor: "dishwasher_display", width: .77, eyeOffset: CONTROL_PANEL_EYE },
  // Face the screen squarely in x and look down over the resident and below the pendant.
  display: { anchor: "tv_screen", width: 2.35, eyeOffset: [0, 3.3, 3] },
  fridge: { anchor: "fridge_body", height: 2.42, eyeOffset: [2, .9, 8] },
  oven: { anchor: "oven_screen", width: 1.42, eyeOffset: CONTROL_PANEL_EYE, aimOffset: [0, -.20, 0] },
  // Keep the console's low power light in front of the resident.
  plug_living: { anchor: "living_power_strip", width: 1.14, eyeOffset: [0, .24, .29], aimOffset: [0, .06, -.02] },
  plug_coffee: { anchor: "coffee_machine", height: .78, eyeOffset: [1.2, 3.5, 8], aimOffset: [.15, .24, 0] },
  purifier: { anchor: "purifier_ring", width: 3.10, eyeOffset: [4, 6, 5], aimOffset: [0, -.29, .02] },
  rice_cooker: { anchor: "rice_cooker_display", width: .53, eyeOffset: CONTROL_PANEL_EYE },
  smart_plug: { anchor: "plug_indicator", width: 1.40, eyeOffset: [-3, 4, 12], aimOffset: [.22, .06, .16] },
  // Shift toward the notes so their full path fits beside the speaker.
  speaker: { anchor: "speaker_led", width: 1.44, eyeOffset: [1, 1.15, 5], aimOffset: [-.18, .107, .13] },
  styler: { anchor: "styler_display", width: .90 },
  washer: { anchor: "washer_display", width: .80, eyeOffset: CONTROL_PANEL_EYE },
};
export const HOUSE_ROOM_VIEWS = {
  entrance: { eye: [-0.72, 6.48, 10.68], aim: [-5.72, 1.08, -1.32], zoom: 2.1 },
  living_room: { eye: [1.1, 7.70, 11.8], aim: [-1.55, 1.32, -1.2], zoom: 1.85 },
  kitchen: { eye: [4.7, 7.52, 11.25], aim: [4.75, 1.12, -1.15], zoom: 1.55 },
  ...Object.fromEntries([...layoutRooms(["utility", "dressing_room", "bedroom", "laundry", "main_bedroom"]
    .map(zone => ({ zone })))].map(([zone, room]) => [zone, secondaryRoomView(room, zone)])),
};
const GUEST_CENTER = guestPlaces[0].map((_, axis) =>
  guestPlaces.reduce((sum, position) => sum + position[axis], 0) / guestPlaces.length);
const GUEST_ANCHOR = [GUEST_CENTER[0], 1, GUEST_CENTER[2]];
const GUEST_VIEW = {
  aim: [GUEST_CENTER[0], .53, GUEST_CENTER[2]],
  eye: [GUEST_CENTER[0] + 2.5, 5.2, GUEST_CENTER[2] + 8],
  zoom: 3.05,
};
const DELIVERY_MS = 1550;
const PARCEL_X = -5.67, PARCEL_Y = .08, PARCEL_Z = -2.94;
const DOOR_LEFT = -6.31, DOOR_RIGHT = -5.15, DOOR_TOP = 2.295;

function deliveryPose(progress) {
  const open = cameraEase(progress / .28);
  const move = cameraEase((progress - .28) / .54);
  const close = cameraEase((progress - .69) / .31);
  return {
    angle: Math.PI * .48 * open * (close - 1),
    y: PARCEL_Y + (move === 1 ? 0 : .27 * Math.sin(Math.PI * move)),
    z: PARCEL_Z - 1.34 * (1 - move),
  };
}

const INSET_LIMIT = 3;
const orderNumber = number => number <= 20 ? String.fromCodePoint(0x245f + number) : String(number);
const INSET_GLOW_MS = 750;
const WARM_WHITE = new THREE.Color("#ffa85f");
const NEUTRAL_WHITE = new THREE.Color("#ffd8b7");
const COOL_WHITE = new THREE.Color("#fff9fb");
const LAMP_SHADE = new THREE.Color("#ffe4b4");

export function hsvColor({ hue, saturation, brightness } = {}) {
  if (![hue, saturation, brightness].every(Number.isFinite)) return null;
  const value = brightness / 100;
  const chroma = value * saturation / 100;
  const segment = ((hue % 360 + 360) % 360) / 60;
  const offset = chroma * (1 - Math.abs(segment % 2 - 1));
  const colors = [[chroma, offset, 0], [offset, chroma, 0], [0, chroma, offset],
    [0, offset, chroma], [offset, 0, chroma], [chroma, 0, offset]];
  return "#" + colors[Math.floor(segment)]
    .map((channel) => Math.round((channel + value - chroma) * 255).toString(16).padStart(2, "0"))
    .join("");
}

export function createLivingLight(lamp, source, glowLevel, cove) {
  const fromTint = lamp.color.clone();
  const targetTint = lamp.color.clone();
  let fromLevel = 0, targetLevel = 0, changedAt = 0;

  return {
    update({ power, color, percent, display_brightness }, now) {
      fromTint.copy(lamp.color);
      targetTint.copy(fromTint);
      fromLevel = glowLevel.value;
      changedAt = now;
      targetLevel = 0;
      if (power === false || (!color && !Number.isFinite(percent))) return false;
      const brightness = display_brightness ?? color?.brightness ?? percent;

      const tint = hsvColor({ ...color, brightness: 100 });
      if (tint && Number.isFinite(brightness)) {
        targetTint.set(tint);
        targetLevel = THREE.MathUtils.clamp(brightness / 100, 0, 1);
        return targetLevel > 0;
      }
      if (Number.isFinite(color?.kelvin)) {
        const kelvin = THREE.MathUtils.clamp(color.kelvin, 2700, 6500);
        if (kelvin < 4000) targetTint.lerpColors(WARM_WHITE, NEUTRAL_WHITE, (kelvin - 2700) / 1300);
        else targetTint.lerpColors(NEUTRAL_WHITE, COOL_WHITE, (kelvin - 4000) / 2500);
        targetLevel = Number.isFinite(brightness) ? THREE.MathUtils.clamp(brightness / 100, 0, 1) : .26;
      } else if (Number.isFinite(brightness)) {
        targetTint.copy(NEUTRAL_WHITE);
        targetLevel = THREE.MathUtils.clamp(brightness / 100, 0, 1);
      }
      return false;
    },
    render(now, instant = false) {
      if (instant) {
        fromTint.copy(targetTint);
        fromLevel = targetLevel;
      }
      const mix = instant ? 1 : THREE.MathUtils.smoothstep(now - changedAt, 0, 1000);
      const level = THREE.MathUtils.lerp(fromLevel, targetLevel, mix);
      lamp.color.lerpColors(fromTint, targetTint, mix);
      lamp.intensity = 84 * level;
      source.color.copy(LAMP_SHADE).lerp(lamp.color, level);
      source.emissive.copy(lamp.color);
      source.emissiveIntensity = 2.4 * level;
      glowLevel.value = level;
      cove?.render(lamp.color, level);
    },
  };
}

const TV_SPILL = {
  kids_party: ["#ffb47f", "#db8fde"],
  party: ["#fba46d", "#ec679e"],
  calm: ["#66a29c", "#b3cdab"],
  cinema: ["#7776ba", "#a0a7ef"],
};

function paintDisplayText(ctx, text, { x, y, width, height, maxSize, align = "left" }) {
  const paragraphs = text.split(/\r?\n/u).map(line => line.match(/\S+\s*|\s+/gu) ?? []);
  let size = maxSize;
  let lines;
  do {
    ctx.font = `600 ${size}px "IBM Plex Sans KR", sans-serif`;
    lines = paragraphs.flatMap(words => {
      const wrapped = [];
      let line = "";
      for (const word of words) {
        if (line && ctx.measureText(line + word.trimEnd()).width > width) {
          wrapped.push(line.trimEnd());
          line = "";
        }
        // A single token (e.g. a Korean compound or URL) may exceed the line width.
        for (const char of word) {
          if (line && char.trim() && ctx.measureText(line + char).width > width) {
            wrapped.push(line);
            line = "";
          }
          line += char;
        }
      }
      return [...wrapped, line.trimEnd()];
    });
    if (lines.length * size * 1.35 <= height || size <= 1) break;
    size = Math.max(1, Math.floor(size * .88));
  } while (true);
  const lineHeight = size * 1.35;
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  lines.forEach((line, index) => ctx.fillText(line, x, y + height / 2 + (index - (lines.length - 1) / 2) * lineHeight));
}

function paintTvLabel(ctx, width, height, label) {
  ctx.font = '600 44px "IBM Plex Sans KR", sans-serif';
  const line = shortDisplayText(ctx, label, width * .46);
  if (!line) return;
  const x = width * .035, y = height * .90;
  ctx.fillStyle = "#403936";
  ctx.fillRect(x, y - 29, ctx.measureText(line).width + 28, 58);
  ctx.fillStyle = "#efe4ca";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(line, x + 14, y);
}

export function entrancePresentation(signals) {
  return {
    packagePresent: signals.includes("package"),
    signal: signals.find((kind) => kind !== "presence" && kind !== "empty"),
  };
}

const TV_SCREEN = { width: 2.12, height: 1.16, center: [-.70, 1.52, -3.419] };
const PENDANT = [-1.42, 2.73, -.23];
const LABEL_ANCHORS = {
  ...LEGACY_ANCHORS, entrance: [-5.45, 1.14, -2.48],
};

export function orientHouseCamera(camera, eye, aim, zoom, viewport) {
  const extent = Math.max(5.35, 7.56 / viewport) / zoom;
  Object.assign(camera, { left: -extent * viewport, right: extent * viewport,
    top: extent, bottom: -extent, near: .1, far: 100 });
  camera.updateProjectionMatrix();
  camera.position.copy(eye);
  camera.lookAt(aim);
  camera.updateMatrixWorld();
}

// Fit the silhouette in camera space. A symmetric margin reserves room around the model.
export function fitViewerCamera(camera, width, height, outline) {
  if (!outline.length) return;
  const bounds = new THREE.Box3().setFromPoints(
    outline.map(point => point.clone().applyMatrix4(camera.matrixWorldInverse)));
  const size = bounds.getSize(new THREE.Vector3());
  const scale = Math.min(width * .94 / size.x, height * .88 / size.y);
  const center = bounds.getCenter(new THREE.Vector3());
  Object.assign(camera, {
    left: center.x - width / (2 * scale), right: center.x + width / (2 * scale),
    top: center.y + height / (2 * scale), bottom: center.y - height / (2 * scale),
  });
  camera.updateProjectionMatrix();
}

function boxCorners(x, y, z) {
  return x.flatMap(a => y.flatMap(b => z.map(c => new THREE.Vector3(a, b, c))));
}

function viewportBounds(points, camera, width, height) {
  const projected = points.map(point => point.project(camera));
  return {
    left: (1 + Math.min(...projected.map(point => point.x))) * width / 2,
    right: (1 + Math.max(...projected.map(point => point.x))) * width / 2,
    top: (1 - Math.max(...projected.map(point => point.y))) * height / 2,
    bottom: (1 - Math.min(...projected.map(point => point.y))) * height / 2,
  };
}

export function projectHouseLabels(camera, width, height, cleanerPosition, viewer = false, positions = LABEL_ANCHORS) {
  const point = new THREE.Vector3();
  const project = (position) => {
    point.fromArray(position).project(camera);
    return { x: (point.x + 1) * width / 2, y: (1 - point.y) * height / 2 };
  };
  const bounds = (min, max) => viewportBounds(
    boxCorners([min[0], max[0]], [min[1], max[1]], [min[2], max[2]]), camera, width, height);
  const anchors = Object.fromEntries(Object.entries(positions).map(([id, position]) => [id, project(position)]));
  if (cleanerPosition) anchors.cleaner_01 = project([cleanerPosition.x, .50, cleanerPosition.z]);
  const { width: w, height: h, center: [x, y, z] } = TV_SCREEN;
  const [px, py, pz] = PENDANT;
  return {
    anchors,
    screen: bounds([x - w / 2, y - h / 2, z], [x + w / 2, y + h / 2, z]),
    pendant: bounds([px - .49, py - .24, pz - .49], [px + .49, py + .65, pz + .49]),
    floor: viewer ? bounds([-3.95, .08, -.95], [.4, .67, 2.8])
      : bounds([-4.96, .08, -3.54], [1.46, .08, 3.72]),
    ...(viewer ? { table: bounds([2.57, .08, .65], [5.75, 1.05, 3.04]) } : {}),
  };
}

export function layoutViewerLabels(markers, width, height, clearance) {
  const gap = 8;
  const clamp = THREE.MathUtils.clamp;
  const placed = [];
  const obstacles = Object.values(clearance).filter(Boolean);
  const ordered = [...markers].sort((a, b) => Number(b.required) - Number(a.required) || a.y - b.y);
  for (const box of ordered) {
    const { id, x, y, width: w, height: h } = box;
    if (w > width - 2 * gap || h > height - 54 - gap) continue;
    const side = id === "light_01" ? clearance.pendant : null;
    const table = id === "oven_01" ? clearance.table : null;
    const above = [x - w / 2, y - h - 12];
    const candidates = [
      ...(side ? [[side.left - w - gap, y - h / 2]] : []),
      above, [x - w - gap, y - h - gap], [x + gap, y - h - gap],
      [x - w - gap, y - h / 2], [x + gap, y - h / 2], [x - w / 2, y + gap],
      ...(table ? [[table.right + gap, y + gap], [table.right + gap, y + h / 2]] : []),
    ];
    const blockers = [...obstacles, ...placed];
    const alternatives = [];
    for (const other of blockers) {
      alternatives.push([above[0], other.top - h - gap], [other.left - w - gap, above[1]],
        [other.right + gap, above[1]], [above[0], other.bottom + gap]);
    }
    const distance = ([left, top]) => (left - above[0]) ** 2 + (top - above[1]) ** 2;
    candidates.push(...alternatives.sort((a, b) => distance(a) - distance(b)));
    for (const [candidateX, candidateY] of candidates) {
      const left = clamp(candidateX, gap, width - w - gap);
      const top = clamp(candidateY, 54, height - h - gap);
      const right = left + w, bottom = top + h;
      if (blockers.some(other => left < other.right + gap && right > other.left - gap &&
          top < other.bottom + gap && bottom > other.top - gap)) continue;
      placed.push({ ...box, left, top, right, bottom });
      break;
    }
  }
  return placed;
}

export function layoutHouseLabels(markers, viewWidth, viewHeight, { screen, pendant, floor, ...otherClearance } = {}) {
  const gap = 8;
  const minTop = 46;
  const bottom = viewHeight - 44;
  const clamp = THREE.MathUtils.clamp;
  const obstacles = [screen, pendant, floor, ...Object.values(otherClearance)].filter(Boolean);
  const priority = ({ focused, required }) => focused ? 2 : required ? 1 : 0;
  const boxes = markers.filter(({ width, height }) => width <= viewWidth - 2 * gap && height <= bottom - minTop)
    .sort((a, b) => priority(b) - priority(a) || a.y - b.y);
  const placed = [];
  for (const box of boxes) {
    const { id, x, y, width, height } = box;
    const toSide = id === "light_01" && pendant;
    const preferredLeft = clamp(toSide ? pendant.left - width - 12 : x - width / 2, gap, viewWidth - width - gap);
    const preferredTop = clamp(y - (toSide ? height / 2 : height + 12), minTop, bottom - height);
    const blockers = [...obstacles, ...placed];
    const columns = [preferredLeft];
    if (priority(box)) {
      columns.push(...blockers.flatMap((other) => [other.left - width - gap, other.right + gap]));
      columns.sort((a, b) => Math.abs(a - preferredLeft) - Math.abs(b - preferredLeft));
    }
    let best, distance = Infinity;
    for (const left of columns) {
      const horizontal = (left - preferredLeft) ** 2;
      if (horizontal >= distance) break;
      const right = left + width;
      if (left < gap || right > viewWidth - gap) continue;
      const column = blockers.filter((other) => left < other.right + gap && right > other.left - gap);
      const rows = [preferredTop];
      if (priority(box)) {
        rows.push(...column.flatMap((other) => [other.top - height - gap, other.bottom + gap]));
        rows.sort((a, b) => Math.abs(a - preferredTop) - Math.abs(b - preferredTop));
      }
      const top = rows.find((row) => row >= minTop && row + height <= bottom &&
        column.every((other) => row >= other.bottom + gap || row + height + gap <= other.top));
      if (top === undefined) continue;
      const score = horizontal + (top - preferredTop) ** 2;
      if (score < distance) {
        best = { ...box, left, right, top, bottom: top + height };
        distance = score;
      }
    }
    if (best) placed.push(best);
  }
  return placed;
}

export { replaceHouseMarkers } from "./marker-refresh.js";

const CAPTION_SEPARATOR = " · ";
const CAPTION_ARROW = " → ";

function compactFridgeReading(content, notice) {
  return notice ? content.replace(notice, fridgeNoticeLabel(notice)) : content;
}

function insetTransition(change, type, observed) {
  const normalize = text => text?.replace(/\s+/gu, " ").trim();
  const before = normalize(change.before);
  const after = normalize(change.after) || normalize(observed) || "상태가 바뀌었어요";
  if (!before) return [after];

  const originalBefore = before.split(CAPTION_SEPARATOR);
  if (type === "display" && after === "꺼짐" && before !== after) return [originalBefore[0], after];

  const afterPieces = after.split(CAPTION_SEPARATOR);
  const beforePieces = originalBefore.filter(piece => {
    const match = afterPieces.indexOf(piece);
    if (match === -1) return true;
    afterPieces.splice(match, 1);
    return false;
  });
  const pieces = [beforePieces.join(CAPTION_SEPARATOR), afterPieces.join(CAPTION_SEPARATOR)].filter(Boolean);
  if (pieces.length) return pieces;

  const { beforeKelvin, afterKelvin } = change;
  if (type === "light" && Number.isFinite(beforeKelvin) && Number.isFinite(afterKelvin) && beforeKelvin !== afterKelvin) {
    return [`${beforeKelvin}K`, `${afterKelvin}K`];
  }
  return [after];
}

function createNowPlaying(className) {
  const node = document.createElement("span");
  const glyph = document.createElement("span");
  const cover = document.createElement("img");
  const name = document.createElement("span");
  node.className = `house-now-playing ${className}`;
  node.hidden = true;
  glyph.className = "house-now-playing-glyph";
  glyph.setAttribute("aria-hidden", "true");
  cover.alt = "";
  cover.referrerPolicy = "no-referrer";
  cover.hidden = true;
  name.className = "house-now-playing-name";
  node.append(glyph, cover, name);
  return {
    node,
    render(track) {
      node.hidden = !track;
      if (!track) return;
      if (name.textContent !== track.name) {
        name.textContent = track.name;
        node.title = `재생 중: ${track.name}`;
      }
      glyph.hidden = !track.resolved;
      cover.hidden = !track.cover;
      if (track.cover && cover.src !== track.cover) cover.src = track.cover;
    },
  };
}

// The shared cutaway uses one scene for the overview, insets, and manual selection.
export function createHouse(stage, {
  decorateLabel, viewer = false, sampleReadings, timelineInsets = false,
  createRenderer = options => new THREE.WebGLRenderer(options),
} = {}) {
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const renderer = createRenderer({antialias:true, alpha:true});
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.16;
  renderer.domElement?.setAttribute("aria-hidden", "true");
  stage.append(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera();
  const lamp = new THREE.PointLight(WARM_WHITE, 0, 4.0, 2);
  lamp.position.set(-1.42, 2.44, -.23);
  const kitchenLight = new THREE.PointLight("#fff7ec", 14, 4.3, 2);
  kitchenLight.position.set(4.18, 3.05, -.76);
  scene.add(lamp, kitchenLight);

  const roomLighting = {
    livingTint: { value: lamp.color },
    livingLevel: { value: 0 },
    tvFloorTint: { value: new THREE.Color() },
    tvWallTint: { value: new THREE.Color() },
    tvLevel: { value: 0 },
  };

  function addRoomLighting(shader) {
    Object.assign(shader.uniforms, roomLighting);
    shader.vertexShader = `varying vec3 housePosition;\n${shader.vertexShader}`.replace(
      "#include <worldpos_vertex>",
      "#include <worldpos_vertex>\nhousePosition = (modelMatrix * vec4(transformed, 1.0)).xyz;",
    );
    shader.fragmentShader = `
      varying vec3 housePosition;
      uniform vec3 livingTint, tvFloorTint, tvWallTint;
      uniform float livingLevel, tvLevel;
      ${shader.fragmentShader}
    `.replace("#include <opaque_fragment>", `
      // Bounce falls across the actual surfaces and fades at the room boundaries.
      if (housePosition.x > -5.05 && housePosition.x < 1.48) {
        vec3 lampOffset = (housePosition - vec3(-1.48, 0.55, -0.20)) / vec3(4.0, 3.0, 5.4);
        float roomEdge = smoothstep(-5.05, -4.24, housePosition.x)
                        * (1.0 - smoothstep(0.52, 1.48, housePosition.x));
        float bounce = livingLevel * roomEdge * (1.0 - smoothstep(0.10, 1.12, length(lampOffset)));
        vec3 litSurface = outgoingLight * mix(vec3(1.0), livingTint, 0.9);
        litSurface += (0.18 + 0.55 * diffuseColor.rgb) * livingTint;
        outgoingLight = mix(outgoingLight, litSurface, bounce);

        if (tvLevel > 0.0) {
          vec3 tvOffset = (housePosition - vec3(-0.70, 1.24, -3.45)) / vec3(1.92, 2.4, 2.36);
          float reflection = tvLevel * roomEdge * (1.0 - smoothstep(0.18, 1.0, length(tvOffset)));
          vec3 screenTint = mix(tvFloorTint, tvWallTint, smoothstep(0.10, 2.22, housePosition.y));
          outgoingLight += (0.13 + 0.32 * diffuseColor.rgb) * screenTint * reflection;
        }
      }
      #include <opaque_fragment>
    `);
  }

  const mainLight = new THREE.DirectionalLight("#fff0d8", 2.4);
  mainLight.position.set(-5,12,7); mainLight.castShadow = true;
  Object.assign(mainLight.shadow.camera,{left:-11,right:11,top:9,bottom:-9,near:.5,far:35});
  mainLight.shadow.mapSize.set(2048,2048);
  mainLight.shadow.normalBias = .03;
  const skyLight = new THREE.HemisphereLight("#fff5e7","#ac8877",1.65);
  scene.add(mainLight, skyLight);
  const fill = new THREE.DirectionalLight("#eee6ff", .75);
  fill.position.set(5,5,-7); scene.add(fill);

  function material(color, props = {}) {
    const surface = new THREE.MeshStandardMaterial({ color, roughness: .78, ...props });
    surface.onBeforeCompile = addRoomLighting;
    return surface;
  }
  function emissiveScreen(width, height, texture, center, device) {
    // Canvas pixels set the brightness. Bypass room lighting, fog and exposure.
    const surface = new THREE.MeshBasicMaterial({
      map: texture, color: "#ffffff", toneMapped: false, fog: false,
    });
    const screen = plane(width, height, surface, ...center, device);
    screen.castShadow = screen.receiveShadow = false;
    return screen;
  }
  const deviceDisplays = [];
  function applianceDisplay(name, width, height, location, parent, { portrait = false } = {}) {
    const texture = canvasTexture(384, Math.round(384 * height / width));
    const screen = emissiveScreen(width, height, texture.texture, location, parent);
    screen.name = name;
    let text = "", icon, image, glyph, title;
    const redraw = () => texture.paint((ctx, w, h) => {
      ctx.fillStyle = "#202421";
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#e4f2df";
      const hasIcon = icon || image || glyph;
      const iconSize = portrait ? w * (title ? .16 : .30) : h * .84;
      const iconX = portrait ? (title ? w - 28 - iconSize / 2 : w / 2) : w - h * .54;
      const iconY = portrait ? (title ? 72 : h * .17) : h * .50;
      ctx.font = `600 ${Math.round(portrait ? iconSize * .84 : h * .64)}px "IBM Plex Sans KR", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      if (icon) {
        ctx.save();
        ctx.translate(iconX, iconY);
        ctx.scale(h * .29, h * .29);
        ctx.strokeStyle = "#c9ebbf";
        ctx.lineWidth = .16;
        ctx.lineCap = "round";
        ctx.beginPath();
        icon(ctx);
        ctx.stroke();
        ctx.restore();
      }
      if (image?.naturalWidth) {
        ctx.drawImage(image, iconX - iconSize / 2, iconY - iconSize / 2, iconSize, iconSize);
      } else if (glyph) {
        ctx.fillText(glyph, iconX, iconY);
      }
      if (portrait) {
        if (!text) return;
        const inset = 28;
        const textWidth = w - 2 * inset;
        let top = hasIcon ? h * .32 : 24;
        if (title) {
          ctx.fillStyle = "#f2d39d";
          paintDisplayText(ctx, title, {
            x: inset, y: 16, width: textWidth - (hasIcon ? iconSize + 12 : 0), height: 112, maxSize: 68,
          });
          ctx.fillStyle = "#778673";
          ctx.fillRect(inset, 134, textWidth, 3);
          ctx.fillStyle = "#e4f2df";
          top = 157;
        }
        paintDisplayText(ctx, text, { x: inset, y: top, width: textWidth, height: h - top - 26, maxSize: title ? 52 : 58 });
        return;
      }
      const textWidth = hasIcon ? w - h : w;
      const line = shortDisplayText(ctx, text, textWidth - 16);
      if (line) ctx.fillText(line, textWidth / 2, h * .50);
    });
    deviceDisplays.push(redraw);
    return (value, symbol, art, character, heading) => {
      text = value;
      icon = symbol;
      glyph = character;
      title = heading;
      if (art !== image?.src) {
        image = art ? new Image() : undefined;
        if (image) {
          const pending = image;
          pending.onload = () => {
            if (image !== pending) return;
            redraw();
            queue();
          };
          pending.src = art;
        }
      }
      redraw();
    };
  }

  const oak=material("#b98f65"), wood=material("#936d51"), stone=material("#efe4ca"), wall=material("#e9dfca");
  const sage=material("#777d68"), cream=material("#e5c8a5"), dark=material("#403936"), glass=material("#292334",{roughness:.29});
  const brass=material("#ad7544",{metalness:.5,roughness:.31}), linen=material("#b18b72"), ivory=material("#eee0c5");
  const steel=material("#c4a99f",{metalness:.31}), tile=material("#c4b49e");
  const foliage=["#65744e","#88946a","#a3a67a"].map(color=>material(color));
  let furnishings = scene;
  function mesh(geometry, surface, x,y,z,parent=furnishings) {
    const object = new THREE.Mesh(geometry,surface);
    object.position.set(x,y,z); object.castShadow=true;object.receiveShadow=true;parent.add(object);return object;
  }
  function box(w,h,d,s,x,y,z,r=.035,parent=furnishings) {
    return mesh(roundedGeometry(w,h,d,r),s,x,y,z,parent);
  }
  function disk(r,h,s,x,y,z,parent=furnishings,bottom=r) {
    return mesh(new THREE.CylinderGeometry(r,bottom,h,48),s,x,y,z,parent);
  }
  function sphere(w,h,d,s,x,y,z,parent=furnishings) {
    const object=mesh(new THREE.SphereGeometry(1,24,14),s,x,y,z,parent);
    object.scale.set(w,h,d);return object;
  }
  function tube(points,r,s,parent=furnishings) {
    const path=new THREE.CatmullRomCurve3(points.map(point=>new THREE.Vector3(...point)));
    return mesh(new THREE.TubeGeometry(path,24,r,8,false),s,0,0,0,parent);
  }
  function plane(w,h,s,x,y,z,parent=furnishings) {
    const object=mesh(new THREE.PlaneGeometry(w,h),s,x,y,z,parent);
    object.castShadow=false;return object;
  }
  function group(x,y,z,parent=furnishings) {
    const object=new THREE.Group();object.position.set(x,y,z);parent.add(object);return object;
  }
  function canvasTexture(width,height,draw) {
    const canvas=document.createElement("canvas");canvas.width=width;canvas.height=height;
    const ctx=canvas.getContext("2d");const texture=new THREE.CanvasTexture(canvas);
    texture.colorSpace=THREE.SRGBColorSpace;texture.anisotropy=renderer.capabilities.getMaxAnisotropy();
    return {texture, paint(painter=draw){painter(ctx,width,height);texture.needsUpdate=true}};
  }
  function textile(base, thread) {
    const surface=canvasTexture(512,256,(ctx,w,h)=>{
      ctx.fillStyle=base;ctx.fillRect(0,0,w,h);
      for(let i=0;i<3000;i++){
        ctx.globalAlpha=.13 + (i%6)*.045;ctx.fillStyle=thread;
        ctx.fillRect((i*239)%w,(i*137)%h,1+(i%6),1);
      }
      ctx.globalAlpha=1;
    });
    surface.paint();
    return material("#ffffff",{map:surface.texture,bumpMap:surface.texture,bumpScale:.025});
  }

  const backing = new THREE.Mesh(new THREE.PlaneGeometry(120,120),new THREE.ShadowMaterial({opacity:.16}));
  backing.rotation.x=-Math.PI/2;backing.position.y=-.48;backing.receiveShadow=true;scene.add(backing);
  const foundation = material("#d6b498");
  const utilityTile = material("#aeb5ae");
  const utilityGrout = material("#d2d5cc");
  const mainRooms = new Map();
  function roomShell(zone, room) {
    const parent = group(0, 0, 0, scene);
    parent.name = `house_room_${zone}`;
    const [x, , z] = roomCenter(room, 0);
    const width = room.x[1] - room.x[0], depth = room.z[1] - room.z[0];
    box(width, .42, depth, foundation, x, -.22, z, .05, parent);
    const bedroom = zone === "bedroom" || zone === "main_bedroom";
    const utility = zone === "utility";
    box(width, .12, depth, utility ? utilityGrout : bedroom ? oak : stone, x, -.026, z, .018, parent);
    const high = 2.7;
    const wallZ = room.z[0] + .125;
    if (zone === "entrance") {
      for (const [left, right] of [[room.x[0], DOOR_LEFT], [DOOR_RIGHT, room.x[1]]]) {
        box(right - left, high, .22, wall, (left + right) / 2, high / 2 + .02, wallZ, .02, parent);
      }
      const height = high + .02 - DOOR_TOP;
      box(DOOR_RIGHT - DOOR_LEFT, height, .22, wall, (DOOR_LEFT + DOOR_RIGHT) / 2, DOOR_TOP + height / 2, wallZ, .02, parent);
    } else {
      box(width, high, .22, wall, x, high / 2 + .02, wallZ, .05, parent);
    }
    if (!room.secondary) {
      box(width, .15, .076, ivory, x, .15, -3.705, .012, parent);
      return parent;
    }
    const left = room.x[0], back = room.z[0];
    if (bedroom) {
      box(1.34, .38, 1.85, oak, left + 2.37, .24, back + 1.38, .05, parent);
      box(1.29, .22, 1.76, linen, left + 2.37, .48, back + 1.38, .08, parent);
      box(1.34, .62, .10, oak, left + 2.37, .37, back + .46, .04, parent);
      box(.80, .12, .34, cream, left + 2.37, .61, back + .78, .05, parent);
    }
    if (zone === "dressing_room") {
      for (const end of [1.76, 2.96]) box(.075, 1.18, .075, wood, left + end, .65, back + .56, .015, parent);
      box(1.27, .07, .07, brass, left + 2.36, 1.21, back + .56, .016, parent);
    }
    if (utility) {
      for (let row = 0; row < 10; row++) for (let col = 0; col < 3; col++) {
        box(.56, .025, .778, utilityTile, left + .29 + col * .58, .047, back + (row + .5) * depth / 10, .006, parent);
      }
      box(.13, 1.58, 2.94, wall, left + .065, .856, back + 1.47, .024, parent).name = "utility_partition";
      box(.56, .055, .072, sage, x, 1.60, back + .29, .012, parent);
    }
    if (zone === "laundry") {
      box(1.14, .075, .48, oak, left + 2.39, .91, back + .50, .016, parent);
      box(1.14, .075, .48, oak, left + 2.39, .38, back + .50, .016, parent);
      for (const end of [1.86, 2.92]) box(.08, .9, .48, wood, left + end, .49, back + .50, .016, parent);
    }
    return parent;
  }
  for (const [zone, room] of Object.entries(MAIN_ROOMS)) mainRooms.set(zone, roomShell(zone, room));
  furnishings = mainRooms.get("living_room");
  const planks=["#c48e61","#c5956b","#c99768","#d0a276","#d2a576","#c99265"].map(color=>material(color));
  for(let row=0;row<19;row++){
    const z=-3.54+row*.393;
    let x=-4.96,n=0;
    while (x<1.46){
      const width=Math.min(n===0?[.74,1.29,1.82][row%3]:2.1,1.46-x);
      if(width>.035) box(width-.015,.04,.378,planks[(row*7+n*3)%planks.length],x+width/2,.055,z,.009);
      x+=width;n++;
    }
  }
  furnishings = mainRooms.get("kitchen");
  const kitchenTileWidth = (MAIN_ROOMS.kitchen.x[1] - MAIN_ROOMS.kitchen.x[0]) / 10;
  for(let row=0;row<10;row++) for(let col=0;col<10;col++){
    box(kitchenTileWidth - .014,.028,.735,(row+col)%4===0?stone:tile,
      MAIN_ROOMS.kitchen.x[0] + (col + .5) * kitchenTileWidth,.052,-3.38+row*.75,.006);
  }
  furnishings = mainRooms.get("entrance");
  for(let row=0;row<10;row++) for(let col=0;col<3;col++){
    box(.52,.025,.737,(row+col)%2===0?tile:stone,-6.35+col*.535,.052,-3.38+row*.75,.006);
  }

  box(.22,2.7,3.29,wall,-6.61,1.37,-2.30,.035);
  for (const x of [DOOR_LEFT - .06, DOOR_RIGHT + .06]) box(.12,2.24,.10,oak,x,1.19,-3.685,.03);
  box(1.40,.13,.10,oak,-5.73,2.36,-3.685,.03);
  box(1.40,.09,.10,oak,-5.73,.13,-3.685,.025);
  const entranceDoor = group(DOOR_LEFT,0,-3.61);
  entranceDoor.name = "entrance_door";
  box(1.16,2.13,.06,wood,.58,1.23,0,.045,entranceDoor);
  box(.028,1.78,.023,oak,.20,1.23,.04,.006,entranceDoor);
  const entrySignal=material("#694a3c",{emissive:"#f0bc82",emissiveIntensity:0});
  box(.10,.24,.06,entrySignal,1.02,1.17,.08,.02,entranceDoor);
  box(1.22,.035,.79,textile("#7e6654","#b5a089"),-5.73,.07,-2.19,.06);
  box(1.36,.46,.49,oak,-5.77,.38,1.93,.06);
  box(1.25,.12,.53,cream,-5.77,.66,1.93,.045);
  for(const x of [-6.26,-5.27]) box(.10,.22,.36,wood,x,.16,1.93,.02);
  const parcel = group(PARCEL_X,PARCEL_Y,PARCEL_Z);
  parcel.name = "delivery_parcel";
  box(.54,.42,.46,material("#bf8e5f"),0,.22,0,.035,parcel);
  box(.089,.427,.474,cream,0,.23,0,.006,parcel);
  box(.20,.012,.12,ivory,.12,.449,.055,.003,parcel);

  const styler = group(-6.21,.075,-1.36,scene);
  styler.rotation.y = Math.PI / 2;
  box(.65,1.96,.57,material("#baa391"),0,.98,0,.062,styler);
  box(.58,1.85,.063,ivory,0,1.02,.307,.046,styler);
  box(.041,.43,.047,brass,.207,1.05,.35,.013,styler);
  box(.43,.16,.016,glass,0,1.62,.346,.017,styler);
  const stylerScreen = applianceDisplay("styler_display", .35, .098, [-.026, 1.62, .356], styler);
  const stylerLed = new THREE.MeshBasicMaterial({ color: "#514a47", toneMapped: false });
  sphere(.019,.019,.012,stylerLed,.177,1.62,.359,styler).name = "styler_led";
  box(.49,.055,.45,dark,0,.042,0,.013,styler);
  wordmark("LG", .09, .04, "#8a8378", 0, 1.80, .341, styler);

  const washer = group(-6.17, .075, -.70,scene);
  box(.78, 1.08, .72, steel, 0, .56, 0, .066, washer);
  box(.72, 1.00, .055, ivory, 0, .56, .37, .049, washer);
  disk(.30, .06, brass, 0, .45, .416, washer).rotation.x = Math.PI / 2;
  disk(.24, .08, glass, 0, .45, .429, washer).rotation.x = Math.PI / 2;
  const drum = group(0, .45, .477, washer);
  drum.name = "washer_drum";
  disk(.17, .015, steel, 0, 0, 0, drum).rotation.x = Math.PI / 2;
  for (let index = 0; index < 6; index++) {
    const angle = index * Math.PI / 3;
    sphere(.027, .034, .01, dark, Math.cos(angle) * .11, Math.sin(angle) * .11, .007, drum);
  }
  box(.42, .113, .018, glass, .063, .92, .407, .012, washer);
  const washerScreen = applianceDisplay("washer_display", .34, .086, [.039, .92, .418], washer);
  const washerLed = new THREE.MeshBasicMaterial({ color: "#514a47", toneMapped: false });
  sphere(.017,.017,.010,washerLed,.244,.92,.42,washer).name = "washer_led";
  wordmark("LG", .09, .04, "#8a8378", -.23, .91, .406, washer);
  washer.visible = false;

  furnishings = mainRooms.get("living_room");
  const windowGlass=material("#d6e5de",{emissive:"#d7e5e3",emissiveIntensity:.35});
  box(2.03,1.49,.05,wood,-3.85,1.68,-3.697,.035);
  box(1.84,1.31,.06,windowGlass,-3.85,1.68,-3.657,.03);
  box(.05,1.33,.06,ivory,-3.85,1.68,-3.61,.02);
  box(1.87,.06,.06,ivory,-3.85,1.72,-3.61,.01);
  box(2.24,.10,.25,ivory,-3.85,.95,-3.60,.025);
  for(let pleat=0;pleat<12;pleat++){
    const x=-4.95+(pleat%6)*.077+(pleat>5?1.81:0);
    box(.108,1.78,.11,pleat%2?ivory:cream,x,1.58,-3.51+(pleat%2)*.027,.037);
  }
  tube([[-5.02,2.52,-3.46],[-3.81,2.52,-3.46],[-2.60,2.52,-3.46]],.025,brass);

  box(3.83,.052,2.64,textile("#d5b59d","#805f4c"),-1.77,.10,.46,.11);
  const carpetLines=material("#ddc5ad");
  for (const z of [-.69,1.61]) box(3.52,.008,.023,carpetLines,-1.77,.13,z,.002);
  for(let i=0;i<40;i++) for(const z of [-.89,1.80]) box(.024,.012,.107,carpetLines,-3.55+i*.091,.119,z,.003);

  const fabric=textile("#dfc5a8","#8c7355");
  box(3.18,.36,.98,fabric,-1.86,.35,2.38,.14);
  box(3.17,.64,.25,fabric,-1.86,.65,2.78,.09);
  for(const x of [-3.30,-.42]){
    box(.28,.49,1.10,fabric,x,.56,2.38,.09);
    for(const z of [2.02,2.77]) box(.095,.22,.10,wood,x,.18,z,.022);
  }
  for(const x of [-2.56,-1.16]){
    box(1.32,.16,.69,fabric,x,.543,2.25,.09);
    const cushion=box(1.30,.48,.19,fabric,x,.798,2.57,.08);cushion.rotation.x=-.11;
  }
  const pillow=box(.44,.43,.22,linen,-2.98,.83,2.47,.09);pillow.rotation.z=-.19;
  const pillow2=box(.43,.40,.23,sage,-.79,.81,2.49,.09);pillow2.rotation.z=.23;
  const throwFold=box(.52,.052,.53,textile("#e9d2a8","#aa8669"),-.62,.835,2.50,.019);
  throwFold.rotation.z=-.08;
  const coffee=disk(.76,.09,oak,-1.69,.57,.54);coffee.scale.set(1.25,1,.71);
  for(const [x,z] of [[-2.06,.38],[-1.26,.37],[-1.69,.78]]) disk(.055,.45,wood,x,.31,z,furnishings,.068);
  box(.37,.047,.26,cream,-1.93,.64,.54,.01).rotation.y=.16;
  box(.31,.033,.22,sage,-1.94,.68,.54,.01).rotation.y=.10;
  disk(.115,.078,ivory,-1.36,.66,.45,furnishings,.075);
  disk(.082,.005,wood,-1.36,.702,.45);
  function plant(x,y,z,scale){
    const plantGroup=group(x,y,z);plantGroup.scale.setScalar(scale);
    disk(.24,.38,linen,0,.23,0,plantGroup,.18);disk(.215,.016,wood,0,.423,0,plantGroup);
    for(let i=0;i<8;i++){
      const angle=i*2.399, dx=Math.cos(angle)*(.22+i*.016), dz=Math.sin(angle)*(.22+i*.016), top=.68+(i%4)*.105;
      tube([[0,.43,0],[dx*.35,top-.11,dz*.35],[dx,top,dz]],.014,foliage[0],plantGroup);
      const leaf=sphere(.092,.036,.23,foliage[i%3],dx,top,dz,plantGroup);leaf.rotation.set(.35-i*.08,angle,.10);
    }
  }
  plant(.94,.075,3.42,1.35);

  const [purifierX, , purifierZ] = DEVICE_MODELS.purifier.anchor;
  const purifier = group(purifierX,.075,purifierZ,scene);
  disk(.228,.055,dark,0,.028,0,purifier);
  disk(.236,.66,ivory,0,.365,0,purifier,.218);
  for(let i=0;i<5;i++) disk(.238-i*.001,.012,steel,0,.137+i*.046,0,purifier);
  disk(.191,.025,dark,0,.704,0,purifier);
  const purifierLed = new THREE.MeshBasicMaterial({ color: "#514a47", toneMapped: false });
  ring(.211,.012,purifierLed,0,.709,0,purifier).name = "purifier_ring";
  for(let i=-2;i<=2;i++) box(.24,.011,.015,steel,0,.721,i*.052,.004,purifier);

  const speaker=group(-1.34,.59,-3.02,scene);
  speaker.visible = false;
  disk(.13,.29,dark,0,.145,0,speaker);
  disk(.132,.205,textile("#514a47","#a99989"),0,.122,0,speaker);
  disk(.11,.020,steel,0,.286,0,speaker);
  const speakerLedOff = "#342c27";
  const speakerLed = new THREE.MeshBasicMaterial({ color: speakerLedOff, toneMapped: false });
  sphere(.060,.060,.028,speakerLed,.035,.222,.131,speaker).name = "speaker_led";

  box(2.27,.48,.60,oak,-.72,.35,-3.15,.055).name = "tv_console";
  for(let i=0;i<3;i++){
    const x=-1.44+i*.72;
    box(.68,.35,.026,wood,x,.36,-2.84,.025);
    for(let slat=0;slat<8;slat++) box(.024,.30,.021,oak,x-.26+slat*.072,.36,-2.818,.006);
  }
  for(const x of [-1.52,.13]) box(.16,.11,.40,wood,x,.12,-3.14,.03);
  function wordmark(text, w, h, color, x, y, z, parent = scene, weight = 700) {
    const mark = canvasTexture(256, Math.round(256 * h / w), (ctx, cw, ch) => {
      ctx.clearRect(0, 0, cw, ch);
      ctx.fillStyle = color;
      ctx.font = `${weight} ${Math.round(ch * .72)}px "IBM Plex Sans KR", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, cw / 2, ch / 2 + 1);
    });
    mark.paint();
    const surface = new THREE.MeshBasicMaterial({ map: mark.texture, transparent: true, toneMapped: false, depthWrite: false });
    return plane(w, h, surface, x, y, z, parent);
  }

  // Wall air conditioner above the TV console's right end.
  const aircon = group(.90, 2.40, -3.62,scene);
  box(.96, .30, .22, ivory, 0, 0, 0, .06, aircon);
  box(.90, .045, .03, steel, 0, -.11, .11, .01, aircon);
  const airconLed = new THREE.MeshBasicMaterial({ color: "#c9c3b7", toneMapped: false });
  plane(.115, .018, airconLed, -.33, .045, .112, aircon).name = "aircon_led";
  const airconScreen = applianceDisplay("aircon_display", .275, .115, [.098, .018, .113], aircon);
  wordmark("LG", .09, .04, "#8a8378", .36, .07, .1125, aircon);

  const boiler = group(7.71, 2.13, -3.61, scene);
  boiler.visible = false;
  box(.82, .90, .26, ivory, 0, 0, 0, .062, boiler).name = "boiler_body";
  box(.66, .068, .238, steel, 0, -.428, .02, .014, boiler);
  for (const x of [-.20, -.10, 0, .10, .20]) {
    box(.055, .014, .014, steel, x, .255, .131, .004, boiler);
  }
  for (const x of [-.21, .21]) {
    disk(.032, .24, brass, x, -.57, .055, boiler);
    disk(.047, .052, steel, x, -.465, .055, boiler);
  }
  box(.64, .244, .035, dark, 0, -.083, .129, .016, boiler);
  const boilerTexture = canvasTexture(384, 167);
  emissiveScreen(.46, .20, boilerTexture.texture, [-.055, -.083, .148], boiler).name = "boiler_display";
  const boilerLed = new THREE.MeshBasicMaterial({ color: "#514a47", toneMapped: false });
  sphere(.037, .037, .014, boilerLed, .243, -.083, .150, boiler).name = "boiler_indicator";
  let boilerMode, boilerTarget;
  const paintBoilerDisplay = () => boilerTexture.paint((ctx, w, h) => {
    ctx.fillStyle = "#202421";
    ctx.fillRect(0, 0, w, h);
    if (boilerMode !== "heat" && boilerMode !== "away") return;
    ctx.fillStyle = boilerMode === "heat" ? "#f2d39d" : "#8b9ce1";
    ctx.font = `600 ${Math.round(h * .67)}px "IBM Plex Sans KR", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    let text = boilerMode === "heat" ? "난방" : "외출";
    if (boilerMode === "heat" && Number.isFinite(boilerTarget)) text = `${boilerTarget}°C`;
    ctx.fillText(shortDisplayText(ctx, text, w - 16), w / 2, h / 2);
  });
  deviceDisplays.push(paintBoilerDisplay);

  // ThinQ ON housing on the TV console.
  const thinq = group(.08, .59, -3.02);
  const thinqStatusRing = new THREE.MeshBasicMaterial({ color: "#8b9ce1", toneMapped: false });
  disk(.143, .008, material("#d9d8d5"), 0, .004, 0, thinq);
  disk(.150, .010, thinqStatusRing, 0, .013, 0, thinq);
  disk(.154, .105, textile("#eeedeb", "#a9a8a5"), 0, .0705, 0, thinq, .150);
  disk(.151, .012, material("#f1f0ee"), 0, .129, 0, thinq, .154);
  const thinqButtonMark = material("#686866");
  for (const x of [-.095, .095]) box(.022, .001, .002, thinqButtonMark, x, .136, 0, .0005, thinq);
  box(.002, .001, .022, thinqButtonMark, .095, .136, 0, .0005, thinq);

  const tvTexture=canvasTexture(1024,576);
  const display=group(0,0,0,scene);
  box(2.25,1.28,.10,dark,-.70,1.52,-3.48,.057,display);
  const tvScreen = emissiveScreen(TV_SCREEN.width, TV_SCREEN.height, tvTexture.texture, TV_SCREEN.center, display);
  tvScreen.name = "tv_screen";
  wordmark("LG", .11, .045, "#bdb6aa", -.70, .905, -3.426, display);
  const pendant = group(...PENDANT,scene);
  mesh(new THREE.LatheGeometry([
    new THREE.Vector2(.10,.16),new THREE.Vector2(.16,.16),new THREE.Vector2(.19,.09),
    new THREE.Vector2(.49,-.17),new THREE.Vector2(.49,-.22),new THREE.Vector2(.46,-.23),
    new THREE.Vector2(.16,.08),new THREE.Vector2(.10,.10)
  ],48),material("#f3d6af",{side:THREE.DoubleSide}),0,0,0,pendant);
  const lampSource=material(LAMP_SHADE,{emissive:WARM_WHITE,emissiveIntensity:0});
  const lampFace = disk(.43,.016,lampSource,0,-.22,0,pendant);
  disk(.053,.47,brass,0,.37,0,pendant);
  disk(.15,.061,brass,0,.61,0,pendant);
  // The returns mark the recessed perimeter without closing the cutaway.
  const cove = createCeilingCove({ width: 6.35, height: 2.64, returnDepth: 1.15 });
  cove.group.position.set(-1.77, .075, -3.722);
  furnishings.add(cove.group);
  const livingLight = createLivingLight(lamp, lampSource, roomLighting.livingLevel, cove);

  const cleanerModel=group(0,0,0,scene);
  box(.53,.19,.30,dark,.82,.16,-2.82,.055,cleanerModel);
  const vacuumLed=material("#778875",{emissive:"#85bfb6",emissiveIntensity:.3});
  const cleaner = createCleanerBody(dark, ivory, steel, vacuumLed);
  cleaner.name = "cleaner_body";
  cleaner.position.set(.82, .064, -2.59);
  cleanerModel.add(cleaner);
  const dock = cleaner.position.clone();
  const trailMaterial = new THREE.MeshBasicMaterial({color:"#66715f",transparent:true,opacity:.62});
  const cleaningTrail = [];
  const route = [[.61,-2.27],[.42,-1.73],[.53,-.70],[.94,.38],[.71,1.21],[.44,1.88],[.61,2.80]];
  const defaultRoute = new THREE.CatmullRomCurve3(route.map(([x,z])=>new THREE.Vector3(x,.078,z)));
  let routeCurve = defaultRoute, cleanerReportedRoom;
  for(let i=0;i<=22;i++){
    const point=routeCurve.getPoint(i/22);
    const dot=disk(.020,.009,trailMaterial,point.x,point.y,point.z,cleanerModel);dot.castShadow=false;cleaningTrail.push(dot);
  }

  furnishings = mainRooms.get("kitchen");
  const cabinet=material("#aba68b");
  const counterLeft = 1.55;
  const sinkX = 4.70;
  const sinkWidth = .89;
  const sinkLeft = sinkX - sinkWidth / 2;
  const backsplashWidth = sinkX + sinkWidth / 2 - counterLeft;
  const riceBayX = 3.51, riceBayWidth = .49, riceShelfTop = .21;
  for (const [left, right] of [[counterLeft, 1.71], [2.77, riceBayX - riceBayWidth / 2],
                              [riceBayX + riceBayWidth / 2, sinkLeft]]) {
    box(right - left,.87,.98,cabinet,(left + right) / 2,.52,-3.10,.028);
  }
  box(riceBayWidth,.12,.98,cabinet,riceBayX,riceShelfTop - .06,-3.10,.012).name = "rice_cooker_shelf";
  box(riceBayWidth,.74,.06,cabinet,riceBayX,.58,-3.54,.01);
  // Leave the sink and dishwasher opening on the right end of the worktop.
  const counterHeight = 1.015, counterThickness = .105;
  box(sinkLeft - counterLeft,counterThickness,1.09,ivory,(counterLeft + sinkLeft) / 2,counterHeight,-3.08,.015)
    .name = "kitchen_worktop";
  box(sinkWidth,.105,.24,ivory,sinkX,1.015,-3.505,.015);
  box(sinkWidth,.105,.23,ivory,sinkX,1.015,-2.65,.015);
  box(backsplashWidth,.34,.036,stone,counterLeft + backsplashWidth / 2,1.235,-3.712,.010);
  for(let i=0;i<Math.floor(backsplashWidth/.321);i++) box(.012,.29,.016,tile,1.66+i*.321,1.245,-3.685,.003);
  const riceDoor = group(riceBayX - .225,.54,-2.585);
  riceDoor.name = "rice_cooker_cabinet_door";
  for (const x of [3.02, riceBayX, 4.00]) {
    const door = x === riceBayX ? riceDoor : group(x,.54,-2.585);
    const center = x === riceBayX ? .225 : 0;
    box(.45,.72,.048,cabinet,center,0,0,.033,door);
    box(.437,.676,.019,sage,center,0,.029,.023,door);
    box(.36,.562,.019,cabinet,center,0,.042,.018,door);
    box(.17,.022,.049,brass,center,.255,.08,.008,door);
  }

  const sink = group(sinkX,1.068,-3.07);
  sink.name = "kitchen_sink";
  box(.86,.034,.59,steel,0,-.111,0,.03,sink);
  for (const x of [-.423, .423]) box(.035,.111,.61,steel,x,-.057,0,.01,sink);
  for (const z of [-.299, .299]) box(.86,.111,.035,steel,0,-.057,z,.01,sink);
  disk(.056,.008,dark,0,-.09,.05,sink);
  tube([[.14,0,-.40],[.14,.32,-.40],[.14,.36,-.25],[.14,.28,-.16]],.027,brass,sink);
  box(.16,.032,.038,brass,.21,.10,-.40,.012,sink);

  const dishwasher = group(sinkX+.025,.075,-3.09,scene);
  dishwasher.visible = false;
  box(.85,.87,.93,steel,0,.435,0,.046,dishwasher);
  box(.81,.78,.065,ivory,0,.45,.455,.040,dishwasher);
  box(.73,.11,.031,dark,0,.745,.496,.016,dishwasher);
  box(.48,.031,.053,brass,0,.634,.51,.009,dishwasher);
  const dishwasherScreen = applianceDisplay("dishwasher_display", .40,.082,[-.032,.745,.514], dishwasher);
  const dishwasherLed = new THREE.MeshBasicMaterial({ color: "#514a47", toneMapped: false });
  sphere(.017,.017,.010,dishwasherLed,.223,.745,.519,dishwasher).name = "dishwasher_led";
  wordmark("LG", .078, .035, "#bdb6aa", -.276, .745, .515, dishwasher);
  const dishwasherSpot = disk(.13,.003,new THREE.MeshBasicMaterial({
    color: "#fa6e52", toneMapped: false,
  }),0,.005,.75,dishwasher);
  dishwasherSpot.scale.z = .66;
  dishwasherSpot.name = "dishwasher_floor_light";
  dishwasherSpot.castShadow = dishwasherSpot.receiveShadow = false;

  const riceCooker = group(riceBayX,riceShelfTop,-2.86,scene);
  riceCooker.scale.setScalar(.68);
  riceCooker.visible = false;
  const riceShell = material("#bbb9b5", { metalness: .35, roughness: .38 });
  const riceLid = material("#414244");
  const riceBase = material("#333436");
  const riceProfile = points => new THREE.LatheGeometry(points.map(([r, y]) => new THREE.Vector2(r, y)), 48);
  mesh(riceProfile([[0,0],[.19,0],[.23,.017],[.27,.061],[.286,.113]]), riceBase, 0,0,0,riceCooker);
  mesh(riceProfile([[.286,.113],[.302,.168],[.305,.248],[.301,.327],[.278,.408],[.256,.438]]),
    riceShell, 0,0,0,riceCooker);
  disk(.255,.021,riceLid,0,.443,0,riceCooker,.256);
  disk(.080,.046,riceBase,0,.476,-.043,riceCooker,.068);
  disk(.074,.011,steel,0,.502,-.043,riceCooker);
  disk(.027,.004,steel,0,.456,.123,riceCooker);
  box(.218,.088,.035,riceLid,0,.236,.292,.031,riceCooker);
  const riceScreen = applianceDisplay("rice_cooker_display", .174,.061,[-.008,.236,.312], riceCooker);
  const riceLed = new THREE.MeshBasicMaterial({ color: "#514a47", toneMapped: false });
  sphere(.009,.009,.006,riceLed,.094,.236,.312,riceCooker).name = "rice_cooker_led";

  const cooktop=group(0,0,0,scene);
  box(1.18,.063,.65,glass,2.24,1.088,-3.03,.034,cooktop);
  function ring(radius,stroke,s,x,y,z,parent) {
    const object=mesh(new THREE.TorusGeometry(radius,stroke,8,42),s,x,y,z,parent);
    object.rotation.x=-Math.PI/2;return object;
  }
  const burner=material("#60576a");
  ring(.157,.009,burner,2.00,1.124,-3.00,cooktop);
  ring(.107,.008,burner,2.43,1.124,-3.13,cooktop);
  ring(.079,.008,burner,2.50,1.124,-2.88,cooktop);
  const lockMaterial=material("#c8352e",{emissive:"#ff3b30",emissiveIntensity:0});
  // Child-safety mode reads as red on the hob itself, so a close-up shows it without a label.
  const safetyGlow = new THREE.Mesh(new THREE.PlaneGeometry(1.02, .62),
    new THREE.MeshBasicMaterial({ color: "#ff3b30", transparent: true, opacity: .32, toneMapped: false, depthWrite: false }));
  safetyGlow.rotation.x = -Math.PI / 2;
  safetyGlow.position.set(2.28, 1.131, -2.80);
  safetyGlow.visible = false;
  cooktop.add(safetyGlow);
  const lockIcon=box(.12,.012,.096,lockMaterial,2.25,1.128,-2.755,.010,cooktop);
  lockIcon.name = "cooktop_lock";
  const lockShackle=ring(.039,.011,lockMaterial,2.25,1.13,-2.807,cooktop);

  const oven=group(0,0,0,scene);
  box(1.05,.73,.14,dark,2.24,.59,-2.569,.052,oven);
  box(.93,.47,.053,glass,2.24,.49,-2.477,.036,oven);
  box(.82,.35,.015,dark,2.24,.49,-2.447,.048,oven);
  const ovenInterior = canvasTexture(128, 64, (ctx, w, h) => {
    const heat = ctx.createRadialGradient(w * .62, h * .21, 2, w * .54, h * .42, w * .52);
    heat.addColorStop(0, "#ffe0a7");
    heat.addColorStop(.43, "#b55726");
    heat.addColorStop(1, "#210e0a");
    ctx.fillStyle = heat;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#62321f";
    ctx.fillRect(13, 39, w - 26, 2);
    ctx.fillRect(11, 49, w - 22, 2);
  });
  ovenInterior.paint();
  const ovenWindow=material("#292332",{
    roughness:.29, emissive:"#fff2dc", emissiveMap:ovenInterior.texture, emissiveIntensity:0,
  });
  const ovenDoor = plane(.74,.28,ovenWindow,2.24,.49,-2.437,oven);
  ovenDoor.name = "oven_window";
  box(.76,.039,.064,steel,2.24,.711,-2.42,.012,oven);
  const ovenTexture=canvasTexture(600,150);
  const ovenScreenMaterial=new THREE.MeshBasicMaterial({map:ovenTexture.texture,toneMapped:false});
  const ovenScreen = plane(.77,.17,ovenScreenMaterial,2.24,.846,-2.488,oven);
  ovenScreen.name = "oven_screen";

  function plugIndicator(parent, x, y, z, radius) {
    const led = material("#778875", { emissive: "#78d6ae", emissiveIntensity: 0 });
    const indicator = disk(radius, .012, led, x, y, z, parent);
    indicator.name = "plug_indicator";
    indicator.rotation.x = Math.PI / 2;
    return led;
  }

  function mountPlug(parent, x, y, z) {
    box(.21, .27, .12, ivory, x, y, z, .027, parent);
    return plugIndicator(parent, x, y + .02, z + .078, .025);
  }

  const kettle = group(0, 0, 0, scene);
  const plugX = 3.13;
  const kettlePlugLed = mountPlug(kettle, plugX, 1.27, -3.53);
  const kettleBody = group(3.56,counterHeight + counterThickness / 2,-3.04,kettle);
  const kettleCord = tube([
    [plugX, 1.17, -3.468], [plugX + .04, 1.09, -3.45], [3.29, 1.084, -3.34],
    [kettleBody.position.x - .12, kettleBody.position.y + .03, kettleBody.position.z - .14],
  ], .014, dark, kettle);
  kettleCord.name = "kettle_cord";
  kettleBody.name = "kettle_body";
  disk(.203,.059,dark,0,.03,0,kettleBody);
  disk(.154,.39,material("#d1a37c"),0,.25,0,kettleBody,.176);
  disk(.154,.035,brass,0,.452,0,kettleBody);
  disk(.046,.05,wood,0,.488,0,kettleBody);
  tube([[.12,.37,0],[.24,.36,0],[.24,.15,0],[.12,.15,0]],.033,dark,kettleBody);
  tube([[-.13,.24,.03],[-.21,.32,.04],[-.23,.40,.05]],.041,brass,kettleBody);

  const livingPlug = group(-.55, .59, -3.01, scene);
  livingPlug.visible = false;
  box(.70, .10, .26, ivory, 0, .05, 0, .026, livingPlug).name = "living_power_strip";
  for (const x of [-.02, .12, .26]) {
    disk(.049, .009, dark, x, .103, -.016, livingPlug).name = "living_strip_socket";
    for (const hole of [x - .015, x + .015]) disk(.008, .004, steel, hole, .109, -.016, livingPlug);
  }
  box(.26, .118, .184, dark, -.197, .159, -.008, .023, livingPlug).name = "living_set_top_box";
  box(.204, .014, .014, steel, -.197, .15, .087, .003, livingPlug);
  tube([[-.285, .055, -.105], [-.35, .026, -.22], [-.34, .017, -.43], [-.36, -.14, -.52]], .014, dark, livingPlug);
  const livingPlugLed = plugIndicator(livingPlug, .257, .052, .135, .035);

  const coffeePlug = group(4.02, counterHeight + counterThickness / 2, -3.34, scene);
  coffeePlug.visible = false;
  const coffeeMachine = group(0, 0, 0, coffeePlug);
  coffeeMachine.name = "coffee_machine";
  box(.42, .069, .50, dark, 0, .0345, .035, .021, coffeeMachine);
  box(.40, .438, .255, cream, 0, .264, -.078, .025, coffeeMachine);
  box(.42, .151, .426, ivory, 0, .445, .006, .029, coffeeMachine);
  box(.35, .079, .016, dark, 0, .435, .221, .012, coffeeMachine);
  disk(.024, .017, brass, .102, .435, .235, coffeeMachine).rotation.x = Math.PI / 2;
  disk(.052, .067, steel, 0, .345, .148, coffeeMachine).name = "coffee_spout";
  box(.31, .016, .201, steel, 0, .073, .179, .009, coffeeMachine);
  for (const x of [-.105, -.07, .07, .105]) box(.01, .006, .152, dark, x, .082, .179, .002, coffeeMachine);
  disk(.064, .127, ivory, 0, .146, .169, coffeeMachine, .044).name = "coffee_cup";
  disk(.050, .006, dark, 0, .210, .169, coffeeMachine);
  tube([[.049, .181, .169], [.095, .176, .169], [.093, .127, .169], [.052, .122, .169]], .012, ivory, coffeeMachine);
  const coffeePlugLed = mountPlug(coffeePlug, .36, .199, -.202);
  tube([[.36, .1, -.144], [.34, .025, -.13], [.25, .022, -.14], [.19, .054, -.119]], .014, dark, coffeePlug);

  const fridge=group(-1.85,0,0,scene);
  box(.95,2.20,1.04,steel,7.73,1.17,-3.23,.08,fridge).name = "fridge_body";
  box(.91,1.57,.075,ivory,7.73,1.48,-2.665,.046,fridge).name = "fridge_door";
  box(.91,.55,.075,ivory,7.73,.382,-2.665,.046,fridge).name = "freezer_door";
  box(.043,.48,.079,steel,7.40,1.39,-2.603,.014,fridge).name = "fridge_handle";
  box(.43,.043,.080,steel,7.70,.56,-2.603,.013,fridge).name = "freezer_handle";
  box(.66,1.35,.025,dark,7.84,1.48,-2.624,.02,fridge);
  let fridgeNoticeItems = new Map();
  const noticeScreen = applianceDisplay("fridge_notice", .64, 1.32, [7.84, 1.48, -2.609], fridge, { portrait: true });
  const noticeLed = new THREE.MeshBasicMaterial({ color: "#514a47", toneMapped: false });
  sphere(.034, .034, .018, noticeLed, 8.07, .78, -2.616, fridge).name = "fridge_notice_led";
  wordmark("LG", .10, .042, "#7d7a74", 8.06, 2.20, -2.596, fridge);

  const freezerScreen = applianceDisplay("freezer_display", .18,.115, [8.01,.36,-2.622], fridge);

  const tableTop=disk(.82,.094,oak,4.15,.86,1.50);
  tableTop.name = "dining_table";tableTop.scale.x=1.23;
  disk(.18,.74,wood,4.15,.44,1.50,furnishings,.25);disk(.36,.08,wood,4.15,.13,1.50);
  for(const [x,z] of [[4.03,2.69],[2.87,1.27],[5.43,1.55]]){
    const chair=group(x,.08,z);
    chair.name = "dining_chair";
    chair.rotation.y = Math.atan2(x - tableTop.position.x, z - tableTop.position.z);
    box(.61,.09,.58,oak,0,.49,0,.047,chair);
    box(.61,.37,.095,sage,0,.86,.255,.037,chair);
    for(const a of [-.23,.23])for(const b of [-.21,.21])disk(.038,b > 0 ? .76 : .45,wood,a,b > 0 ? .38 : .23,b,chair,.031);
  }

  furnishings = scene;

  const projected = new THREE.Vector3();
  const cleanPosition = new THREE.Vector3();
  const fitCamera = new THREE.OrthographicCamera();
  const currentCamera = new THREE.Vector3();
  const currentTarget = new THREE.Vector3();
  let cameraSetting = OVERVIEW, transition, zoom = 1, overviewFit = 1;
  let fitDirty = true;
  const insetQueue = createInsetQueue();
  const insetCamera = new THREE.OrthographicCamera();
  const insetLayer = document.createElement("div");
  insetLayer.className = "house-insets";
  stage.append(insetLayer);
  const orderStrip = document.createElement("div");
  orderStrip.className = "house-order-strip";
  orderStrip.setAttribute("role", "group");
  orderStrip.setAttribute("aria-label", "순서 띠");
  orderStrip.hidden = true;
  stage.append(orderStrip);
  let episodeHistory, episodeId, episodeOrder = 0, orderWidth;
  let orderRows = [], episodeMarks = [];
  let insetOrders = timelineInsets ? [] : null;
  let reserveInsetSpace = false;
  let earlierInsetOrders;
  const insetButtons = new Map();
  const speakerTag = createNowPlaying("house-speaker-tag");
  stage.append(speakerTag.node);
  const insetNumbers = document.createElement("div");
  insetNumbers.className = "house-inset-numbers";
  insetNumbers.setAttribute("aria-hidden", "true");
  stage.append(insetNumbers);
  const floorRings = group(0, 0, 0, scene);
  floorRings.name = "house_floor_rings";
  const floorPoint = new THREE.Vector3();
  function createFloorMark() {
    const root = group(0, 0, 0, floorRings);
    const ink = new THREE.MeshBasicMaterial({ color: "#ffd16a", toneMapped: false, depthTest: false, depthWrite: false });
    const glow = new THREE.MeshBasicMaterial({ color: "#ffe7a6", toneMapped: false,
      transparent: true, depthTest: false, depthWrite: false });
    const outline = ring(.26, .027, ink, 0, 0, 0, root);
    const halo = ring(.33, .038, glow, 0, 0, 0, root);
    for (const mesh of [outline, halo]) {
      mesh.castShadow = mesh.receiveShadow = false;
      mesh.renderOrder = 10;
    }
    const number = document.createElement("span");
    number.className = timelineInsets ? "house-order-number has-leader" : "house-order-number";
    insetNumbers.append(number);
    return { root, halo, glow, number };
  }
  const insetMarks = Array.from({ length: INSET_LIMIT }, createFloorMark);
  let slots = [];
  let previousObservation, manualView, selectedRoom, selectionButton;
  const modelsByKey = {
    cleaner: cleanerModel, light: pendant, display, cooktop, oven, fridge, smart_plug: kettle,
    plug_living: livingPlug, plug_coffee: coffeePlug,
    purifier, styler, speaker, air_conditioner: aircon, boiler, washer, dishwasher, rice_cooker: riceCooker,
  };
  const modelOrigins = {};
  const models = new Map();
  const primaryIds = new Map();
  for (const [key, model] of Object.entries(modelsByKey)) {
    const { id } = DEVICE_MODELS[key];
    model.name = id;
    modelOrigins[key] = model.position.clone();
    models.set(id, model);
    primaryIds.set(key, id);
  }
  const lampOrigin = lamp.position.clone();
  const extraMarkers = new Map();
  let placements = new Map();
  let inventoryKey, roomKeySignature;
  let rooms = layoutRooms(Object.entries(DEVICE_MODELS).filter(([key]) => modelsByKey[key].visible)
    .map(([, { zone }]) => ({ zone })), ROOM_NAMES.entrance);
  const secondaryGeometry = new Map();
  const roomKey = document.createElement("div");
  roomKey.className = "room-key";
  roomKey.setAttribute("role", "group");
  roomKey.setAttribute("aria-label", "집의 공간");
  stage.append(roomKey);
  const roomButtons = new Map();
  const readings = new Map();
  let labels = new Map();
  let inlineDevices = true;
  let presentation = new Map();
  const changeButtons = new Map();
  const changeLayer = document.createElement("div");
  changeLayer.className = "house-change-markers";
  const changeDetail = document.createElement("p");
  changeDetail.className = "house-change-detail";
  changeDetail.setAttribute("role", "status");
  changeDetail.tabIndex = -1;
  changeDetail.hidden = true;
  stage.append(changeLayer, changeDetail);
  let describeChange, markerListener, selectedChange, actAsPerson, markerEpoch, markerRevision;
  let personPanel, personNames = [], observedValues = new Map();
  let personControls = new Map(), sampleSelections = new Set();
  const actions = new Map();
  let cleanerRunning = false, cleaningMoment = true, jobRunning = false, cleanSince = 0;
  let tv, tvKey, tvImageKey;
  const tvImages = new Map();
  let sceneTvImage, sceneTvKey;
  let wallpaperKey, wallpaperText, wallpaperSlides = [], wallpaperSince, wallpaperTimer;
  let activeScene, sceneStartedAt, sceneKey;
  let entranceSignal;
  let entranceSignals = new Map(), deliveryMoment, deliveryStartedAt, departureId, departureStartedAt;
  let viewWidth = 0, viewHeight = 0, request = 0, readyAt = 0;

  parcel.visible = false;
  lockIcon.visible = lockShackle.visible = false;
  cleaningTrail.forEach((dot) => { dot.visible = false; });
  const people = createHousePeople(invalidateObjects);
  scene.add(people.layer);

  function invalidateObjects() {
    renderer.shadowMap.needsUpdate = true;
    queue();
  }

  function loadTvImage(source) {
    const image = new Image();
    image.onload = () => {
      if (image !== sceneTvImage && image !== tvImages.get(tvImageKey) && !wallpaperSlides.includes(image)) return;
      paintTv();
      queue();
    };
    image.src = source;
    return image;
  }

  function showTvArtwork(source) {
    if (sceneTvImage?.src !== source) sceneTvImage = source ? loadTvImage(source) : undefined;
    sceneTvKey = tvKey;
    paintTv();
  }

  function sceneOffset(anchor) {
    return placements.get(anchor)?.offset ?? [rooms.get(anchor)?.shift ?? 0, 0, 0];
  }

  function setScene(input) {
    const result = validateScene(input);
    if (!result.ok) return result;
    const animated = input.slots.some(({ slot }) => slot === "confetti" || Object.hasOwn(motionPresets, slot));
    const key = JSON.stringify([input.slots, animated ? input.moment : null]);
    if (!activeScene || key !== sceneKey) {
      const next = createSceneLayer(input.slots, invalidateObjects);
      next.place(sceneOffset);
      activeScene?.dispose();
      activeScene = next;
      sceneKey = key;
      sceneStartedAt = performance.now();
      scene.add(next.layer);
      people.setLooks(next.looks);
      invalidateObjects();
    }
    showTvArtwork(input.artwork?.tv);
    queue();
    return result;
  }

  function clearScene() {
    if (!activeScene) return;
    activeScene.dispose();
    activeScene = undefined;
    people.setLooks([]);
    showTvArtwork();
    invalidateObjects();
  }

  function setWallpaper(node) {
    const key = node?.dataset.wallpaperImages;
    if (key === wallpaperKey) return;
    wallpaperKey = key;
    wallpaperText = key ? observedValues.get(node.dataset.device)?.ai_wallpaper : undefined;
    wallpaperSince = undefined;
    wallpaperSlides = JSON.parse(key ?? "[]").map(loadTvImage);
    paintTv();
  }

  function paintWallpaper(ctx, width, height, now) {
    const [first, second] = wallpaperSlides;
    if (tv.command !== "ai_wallpaper" || tv.label !== wallpaperText ||
        !first?.naturalWidth || !second?.naturalWidth) return false;
    wallpaperSince ??= now;
    const elapsed = motion.matches ? 0 : Math.max(0, now - wallpaperSince);
    const period = 8000;
    const index = Math.floor(elapsed / period);
    const progress = elapsed % period;
    const pan = elapsed / period * Math.PI;
    function draw(image, alpha, direction) {
      const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
      const w = scale * image.naturalWidth * (motion.matches ? 1 : 1.045);
      const h = scale * image.naturalHeight * (motion.matches ? 1 : 1.045);
      ctx.globalAlpha = alpha;
      ctx.drawImage(image, (width - w) * (.5 + direction * Math.sin(pan) * .45),
        (height - h) / 2, w, h);
    }
    draw(wallpaperSlides[index % 2], 1, 1);
    const fade = Math.max(0, (progress - (period - 1100)) / 1100);
    if (fade) draw(wallpaperSlides[(index + 1) % 2], fade, -1);
    ctx.globalAlpha = 1;
    return true;
  }

  function paintTv(now = performance.now()) {
    clearTimeout(wallpaperTimer);
    tvTexture.paint((ctx, w, h) => {
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, w, h);
      if (!tv) return;
      const templateImage = tvImages.get(tvImageKey);
      if (sceneTvImage) sceneTvKey ??= tvKey;
      const image = sceneTvKey === tvKey && sceneTvImage?.naturalWidth ? sceneTvImage : templateImage;
      if (paintWallpaper(ctx, w, h, now)) {
        if (!motion.matches) wallpaperTimer = setTimeout(() => {
          paintTv();
          queue();
        }, 80);
        return;
      }
      if (!image?.naturalWidth) {
        ctx.fillStyle = "#efe4ca";
        paintDisplayText(ctx, tv.label, { x: w / 2, y: h * .12, width: w * .84, height: h * .76, maxSize: 96, align: "center" });
        return;
      }
      ctx.drawImage(image, 0, 0, w, h);
      const label = tv.command === "play_mood" && Object.hasOwn(TV_SCENES, tv.label)
        ? TV_SCENES[tv.label] : tv.label;
      paintTvLabel(ctx, w, h, label);
    });
  }

  function paths(ctx, strokes) {
    for (const [[x, y], ...points] of strokes) {
      ctx.moveTo(x, y);
      for (const [px, py] of points) ctx.lineTo(px, py);
    }
  }

  function reservationMark(ctx) {
    ctx.rect(-.77, -.56, 1.54, 1.32);
    paths(ctx, [[[-.38,-.81],[-.38,-.36]], [[.38,-.81],[.38,-.36]],
      [[-.77,-.11],[.77,-.11]], [[-.28,.28],[-.07,.48],[.32,.12]]]);
  }

  function snowflake(ctx) {
    for (let index = 0; index < 6; index++) {
      ctx.save();
      ctx.rotate(index * Math.PI / 3);
      paths(ctx, [[[0,0],[0,-1]], [[-.28,-.73],[0,-.5],[.28,-.73]]]);
      ctx.restore();
    }
  }

  function leaf(ctx) {
    ctx.moveTo(-.70,.70);
    ctx.bezierCurveTo(-1,-.45,.14,-.94,.93,-.92);
    ctx.bezierCurveTo(.90,.15,.24,.92,-.70,.70);
    paths(ctx, [[[-.86,.87],[.40,-.33]]]);
  }

  const cookIcons = {
    convection: ctx => paths(ctx, [[[0,0],[0,-.9]], [[0,0],[.79,.45]], [[0,0],[-.79,.45]]]),
    air_fry: ctx => paths(ctx, [[[-.87,-.44],[-.50,-.62],[.78,-.62]], [[-.87,0],[.88,0]], [[-.87,.44],[-.50,.62],[.78,.62]]]),
    grill: ctx => paths(ctx, [[[-.90,-.50],[-.60,.05],[-.30,-.50],[0,.05],[.30,-.50],[.60,.05],[.90,-.50]]]),
    bake: ctx => paths(ctx, [[[-.90,-.62],[.90,-.62]], [[-.90,.62],[.90,.62]]]),
  };

  function paintOven(values) {
    const { preset } = values;
    ovenWindow.emissiveIntensity = running(values) ? 1.55 : 0;
    ovenTexture.paint((ctx, w, h) => {
      ctx.fillStyle = "#201e29";
      ctx.fillRect(0, 0, w, h);
      if (!preset) return;
      const icon = cookIcons[preset.cook_mode];
      if (icon) {
        ctx.save();
        ctx.translate(65, h / 2);
        ctx.scale(35, 35);
        ctx.strokeStyle = "#ffe3b5";
        ctx.lineWidth = .16;
        ctx.beginPath();
        icon(ctx);
        ctx.stroke();
        ctx.restore();
      }
      ctx.fillStyle = "#ffe3b5";
      ctx.font = '600 94px "IBM Plex Sans KR", sans-serif';
      ctx.textAlign = "center";
      const line = shortDisplayText(ctx, `${preset.temp_c}° · ${preset.minutes}분`, w - (icon ? 130 : 24));
      if (line) ctx.fillText(line, w / 2 + (icon ? 45 : 0), 101);
    });
  }

  // Small light and motion cues remain attached to their appliance models.
  function motionCue(parent, name, points, makePart) {
    const cue = group(0,0,0,parent);
    cue.name = name;
    cue.visible = false;
    const parts = points.map((_, index) => makePart(cue, index));
    cue.traverse(part => { part.castShadow = part.receiveShadow = false; });
    let speed = 0, size = 1, since = 0;
    return {
      set(nextSpeed, nextSize = 1) {
        if (nextSpeed && speed !== nextSpeed) since = performance.now();
        speed = nextSpeed;
        size = nextSize;
        cue.visible = speed > 0;
      },
      draw(now) {
        if (!speed || !parent.visible) return false;
        const t = motion.matches ? 0 : Math.max(0, now - since) * speed / 1000;
        parts.forEach((part, i) => {
          const { from, to } = points[i];
          const progress = (t + i / parts.length) % 1;
          part.position.set(...from.map((v, axis) => THREE.MathUtils.lerp(v, to[axis], progress)));
          part.scale.setScalar(size * (.78 + progress * .22));
        });
        return !motion.matches;
      },
    };
  }

  const noteInk = new THREE.MeshBasicMaterial({ color: "#71452e", toneMapped: false });
  // Lead the notes forward and left of the speaker to clear the pendant in the overview.
  const noteTracks = [-.18, -.37, -.56].map((x, i) => ({
    from: [x, .255 + .025 * i, .30 + .035 * i], to: [x, .366 + .025 * i, .39 + .035 * i],
  }));
  const notes = motionCue(speaker, "speaker_notes", noteTracks, parent => {
    const note = group(0, 0, 0, parent);
    sphere(.075, .050, .024, noteInk, 0, 0, 0, note).rotation.z = .28;
    box(.029, .206, .028, noteInk, .058, .094, 0, .010, note);
    box(.087, .037, .028, noteInk, .092, .174, 0, .011, note).rotation.z = -.38;
    for (const part of note.children) {
      part.scale.multiplyScalar(.85);
      part.position.multiplyScalar(.85);
    }
    return note;
  });
  // Reserve the LED and the full note path so device labels stay clear during playback.
  const speakerCueBounds = boxCorners([-.65, .14], [.17, .66], [.11, .59]);
  let speakerPlaying = false;

  function airflowCue(parent, name, tracks, color, length, descend = false) {
    const ink = new THREE.MeshBasicMaterial({ color, toneMapped: false, transparent: true, opacity: .70, depthWrite: false });
    return motionCue(parent, name, tracks, cue => tube([[0,0,0],
      [0,length * .56,descend ? -.026 : .022], [.015,length,descend ? -.067 : .038]],.009,ink,cue));
  }

  const purifierAir = airflowCue(purifier, "purifier_airflow", [-.11, 0, .11].map(x => ({
    from: [x,.74,.02], to: [x,.99,.035],
  })), "#8fbcad", .13);
  const airconAir = airflowCue(aircon, "aircon_airflow", [-.31, -.12, .08, .27].map(x => ({
    from: [x,-.27,.15], to: [x,-.59,.36],
  })), "#9bbfc9", .14, true);
  const steam = airflowCue(riceCooker, "rice_cooker_steam", [-.045, .025, .08].map(x => ({
    from: [x,.53,-.06], to: [x+.035,.83,-.04],
  })), "#fff6e9", .14);
  const activeMotion = [notes, purifierAir, airconAir, steam];
  let washerRunning = false, washerSince = 0;

  function standbyScreen(type, values, screen, led) {
    const state = courseState(type, values);
    const text = state.text || (type === "rice_cooker" ? "--:--" : "");
    screen(text, state.reserved ? reservationMark : undefined);
    led.color.set(state.running ? "#75deab" : state.text ? "#edc178" : "#514a47");
    return state.running;
  }

  function paintPlug(led, { power }) {
    led.color.set(power ? "#778875" : "#8a6c5b");
    led.emissive.set(power ? "#78d6ae" : "#b9946e");
    led.emissiveIntensity = power ? 1.4 : 0;
  }

  const painters = {
    light(values, instant) {
      const now = performance.now();
      const themed = livingLight.update(values, now);
      if (instant) livingLight.render(now, true);
      return themed;
    },
    display(values) {
      tv = tvReading(values);
      tvKey = tv && JSON.stringify(tv);
      tvImageKey = tv?.daylight ? `${tv.template}:day` : tv?.template;
      const wallpaper = tv?.command === "ai_wallpaper";
      roomLighting.tvLevel.value = tv ? (wallpaper ? .30 : .72) : 0;
      if (tv?.template) {
        if (!tvImages.has(tvImageKey)) {
          const svg = renderTv(tvValues(tv.template, undefined, tv.daylight));
          tvImages.set(tvImageKey, loadTvImage(`data:image/svg+xml,${encodeURIComponent(svg)}`));
        }
        const [floorTint, wallTint] = TV_SPILL[tv.template];
        roomLighting.tvFloorTint.value.set(floorTint);
        roomLighting.tvWallTint.value.set(wallTint);
      } else if (tv) {
        roomLighting.tvFloorTint.value.set("#efe4ca");
        roomLighting.tvWallTint.value.set("#efe4ca");
      }
      paintTv();
      return !wallpaper && tv?.template === "kids_party";
    },
    oven: paintOven,
    speaker(values) {
      const { playing, size } = speakerState(values);
      speakerPlaying = playing;
      speakerLed.color.set(playing ? "#fff1be" : speakerLedOff);
      notes.set(playing ? .8 : 0, size);
    },
    purifier(values) {
      const { ring: color, speed } = purifierState(values);
      purifierLed.color.set(color ?? "#514a47");
      purifierAir.set(speed);
    },
    air_conditioner(values) {
      const { led, text, leaf: eco, speed } = airconState(values);
      airconLed.color.set(led ?? "#c9c3b7");
      airconScreen(text, eco ? leaf : undefined);
      airconAir.set(speed);
    },
    boiler({ mode, target_temp }) {
      boilerMode = mode;
      boilerTarget = target_temp;
      paintBoilerDisplay();
      boilerLed.color.set(mode === "heat" ? "#edc178" : mode === "away" ? "#8b9ce1" : "#514a47");
    },
    styler(values) {
      standbyScreen("styler", values, stylerScreen, stylerLed);
    },
    washer(values) {
      const running = standbyScreen("washer", values, washerScreen, washerLed);
      if (running && !washerRunning) washerSince = performance.now();
      washerRunning = running;
    },
    dishwasher(values) {
      dishwasherSpot.visible = standbyScreen("dishwasher", values, dishwasherScreen, dishwasherLed);
    },
    rice_cooker(values) {
      const running = standbyScreen("rice_cooker", values, riceScreen, riceLed);
      steam.set(running ? .75 : 0);
    },
    fridge({ show_notice, super_freeze }) {
      const notice = typeof show_notice === "string" ? show_notice.trim() : "";
      const name = fridgeNoticeItems.get(notice);
      const food = fridgeNoticeFood(name ?? notice);
      noticeScreen(notice, undefined, fridgeIconArt(food?.icon), fridgeIconGlyph(food?.icon), name ?? food?.name);
      noticeLed.color.set(notice ? "#edc178" : "#514a47");
      freezerScreen("", super_freeze === true ? snowflake : undefined);
    },
    cooktop({ child_lock }) {
      lockIcon.visible = lockShackle.visible = child_lock === true;
      lockMaterial.emissiveIntensity = child_lock ? 1.6 : 0;
      safetyGlow.visible = child_lock === true;
    },
    smart_plug: values => paintPlug(kettlePlugLed, values),
    plug_living: values => paintPlug(livingPlugLed, values),
    plug_coffee: values => paintPlug(coffeePlugLed, values),
    cleaner(values) {
      cleanerRunning = running(values);
      const roomName = values.clean?.room;
      if (roomName !== cleanerReportedRoom) {
        cleanerReportedRoom = roomName;
        updateCleanerRoute();
      }
      updateCleanerMotion();
    },
  };
  update(new Map());
  Promise.all([
    document.fonts.load('600 94px "IBM Plex Sans KR"', "170° · 20분"),
  ]).then(() => {
    paintOven(readings.get("oven")?.values ?? {});
    if (tv) paintTv();
    deviceDisplays.forEach(redraw => redraw());
    queue();
  }).catch(() => {});

  function setPresentation(next) {
    let changed = false;
    for (const id of new Set([...models.keys(), ...labels.keys()])) {
      const current = next.get(id) ?? {};
      const previous = presentation.get(id);
      if (JSON.stringify(current) !== JSON.stringify(previous ?? {})) {
        decorateDeviceLabel(id, current);
        changed = true;
      }
    }
    presentation = next;
    if (changed) queue();
  }

  function decorateDeviceLabel(id, appearance = {}) {
    const label = labels.get(id);
    if (!label) return;
    label.classList.toggle("focused", appearance.focused === true);
    decorateLabel?.(label, appearance);
  }

  function update(valuesById, instantId) {
    let changed = false;
    for (const modelKey of Object.keys(painters)) {
      const id = primaryIds.get(modelKey);
      const values = valuesById.get(id) ?? {};
      if (paintReading(modelKey, values, id !== undefined && id === instantId)) changed = true;
    }
    if (changed) {
      renderer.shadowMap.needsUpdate = true;
      queue();
    }
  }

  function paintReading(modelKey, values, instant) {
    const key = JSON.stringify(values);
    if (readings.get(modelKey)?.key === key) return false;
    const theme = painters[modelKey](values, instant) === true;
    readings.set(modelKey, { key, values, theme });
    return true;
  }

  function setFridgeNoticeItems(items) {
    const reading = readings.get("fridge")?.values;
    const notice = typeof reading?.show_notice === "string" ? reading.show_notice.trim() : undefined;
    const changed = items.get(notice) !== fridgeNoticeItems.get(notice);
    fridgeNoticeItems = items;
    if (changed) {
      painters.fridge(reading);
      queue();
    }
  }

  function deviceReading(id) {
    const key = placements.get(id)?.modelKey;
    return primaryIds.get(key) === id ? readings.get(key) : undefined;
  }

  function setSampleReading(id, values) {
    const { modelKey } = deviceFromMarker({ device: id });
    if (Object.hasOwn(sampleReadings ?? {}, id) && Object.hasOwn(painters, modelKey) &&
        paintReading(modelKey, values)) queue();
  }

  function addGenericAppliance({ id, name, anchor: [x, , z] }) {
    const appliance = group(x, .075, z);
    appliance.name = id;
    const body = box(.72,.72,.60,ivory,0,.36,0,.05,appliance);
    const face = wordmark(name, .60,.115, "#534b41", 0,.53,.304,appliance,600);
    models.set(id, appliance);
    extraMarkers.set(id, () => {
      appliance.removeFromParent();
      body.geometry.dispose();
      face.geometry.dispose();
      face.material.map.dispose();
      face.material.dispose();
    });
  }

  function updateRoomKey() {
    const signature = JSON.stringify([...rooms].map(([zone, { name }]) => [zone, name]));
    if (signature === roomKeySignature) return;
    roomKeySignature = signature;
    roomButtons.clear();
    for (const [zone, { name }] of rooms) {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("data-room", zone);
      button.textContent = name;
      button.addEventListener("keydown", keepSpaceForButton);
      button.addEventListener("click", () => selectRoom(zone));
      roomButtons.set(zone, button);
    }
    roomKey.replaceChildren(...roomButtons.values());
    syncRoomButtons();
  }

  function syncRoomButtons() {
    for (const [zone, button] of roomButtons) {
      button.setAttribute("aria-pressed", String(zone === selectedRoom));
    }
  }

  function setInventory(inventory, entranceLabel) {
    const key = JSON.stringify([inventory, entranceLabel]);
    if (key === inventoryKey) return;
    inventoryKey = key;
    rooms = layoutRooms(inventory, entranceLabel);
    for (const [zone, parent] of mainRooms) {
      parent.visible = rooms.has(zone);
      parent.position.x = rooms.get(zone)?.shift ?? 0;
    }
    for (const parent of secondaryGeometry.values()) {
      parent.removeFromParent();
      parent.traverse(object => object.geometry?.dispose());
    }
    secondaryGeometry.clear();
    for (const [zone, room] of rooms) {
      if (room.secondary) secondaryGeometry.set(zone, roomShell(zone, room));
    }
    if (selectedRoom && !rooms.has(selectedRoom)) closeSelection();
    else if (selectedRoom) moveCamera(roomView(selectedRoom), { duration: 0 });
    updateRoomKey();
    fitDirty = true;
    for (const remove of extraMarkers.values()) remove();
    extraMarkers.clear();
    models.clear();
    primaryIds.clear();
    readings.clear();
    for (const model of Object.values(modelsByKey)) {
      model.visible = false;
      model.name = "";
    }
    placements = new Map(placeDevices(inventory, rooms).map(place => [place.id, place]));
    for (const place of placements.values()) {
      const { type, id, modelKey, offset } = place;
      if (!offset) {
        addGenericAppliance(place);
        continue;
      }
      const model = modelsByKey[modelKey];
      model.name = id;
      model.visible = true;
      const origin = modelOrigins[modelKey];
      model.position.set(origin.x + offset[0], origin.y + offset[1], origin.z + offset[2]);
      if (type === "styler" || type === "boiler") model.rotation.y = place.zone === "entrance" ? Math.PI / 2 : 0;
      models.set(id, model);
      primaryIds.set(modelKey, id);
    }
    updateCleanerRoute();
    activeScene?.place(sceneOffset);
    lamp.visible = pendant.visible;
    kitchenLight.visible = rooms.has("kitchen");
    lamp.position.copy(lampOrigin).add(pendant.position.clone().sub(modelOrigins.light));
    invalidateObjects();
  }

  function cleanerZone(roomName) {
    return [...rooms].find(([zone, room]) => zone === roomName || room.name === roomName)?.[0];
  }

  function updateCleanerRoute() {
    const place = placements.get(primaryIds.get("cleaner"));
    if (!place) return;
    const zone = cleanerZone(cleanerReportedRoom) ?? place.zone;
    const room = rooms.get(zone);
    routeCurve = defaultRoute;
    if (zone !== "living_room" || zone !== place.zone) {
      const [centerX, , z] = zone === place.zone ? place.anchor : roomCenter(room, .078);
      // Run down the open side of the kitchen past the dining chairs.
      const x = zone === "kitchen" ? room.x[1] - .58 : centerX;
      const clamp = THREE.MathUtils.clamp;
      const towardFront = zone === "kitchen" || z < (room.z[0] + room.z[1]) / 2;
      const targetZ = towardFront ? room.z[1] - .5 : room.z[0] + .5;
      const local = (wx, wz) => new THREE.Vector3(wx - place.offset[0], .078, wz - place.offset[2]);
      routeCurve = new THREE.CatmullRomCurve3([
        local(x, z), local(clamp(x + .35, room.x[0] + .35, room.x[1] - .35), (z + targetZ) / 2), local(x, targetZ),
      ]);
    }
    for (const [index, dot] of cleaningTrail.entries()) {
      routeCurve.getPoint(index / (cleaningTrail.length - 1), dot.position);
    }
  }

  function cleanerAnchor() {
    return [cleaner.position.x + cleanerModel.position.x, .50, cleaner.position.z + cleanerModel.position.z];
  }

  function project(id, roomAnchor) {
    const position = id === primaryIds.get("cleaner") && jobRunning ? cleanerAnchor()
      : placements.get(id)?.anchor ?? LABEL_ANCHORS[id] ?? roomAnchor;
    projected.fromArray(position);
    projected.project(camera);
    return { x: (projected.x + 1) / 2, y: (1 - projected.y) / 2 };
  }

  function placeLabels() {
    // Measure in stage pixels, before the outer frame scales to the screen.
    const inline = viewWidth >= 720;
    const positions = { ...LABEL_ANCHORS };
    for (const { id, anchor } of placements.values()) positions[id] = anchor;
    if (jobRunning) positions[primaryIds.get("cleaner")] = cleanerAnchor();
    const { anchors, screen, pendant: shade, floor, table } = projectHouseLabels(
      camera, viewWidth, viewHeight, null, viewer, positions);
    const clearance = {
      screen: display.visible && display.position.equals(modelOrigins.display) ? screen : null,
      pendant: pendant.visible && pendant.position.equals(modelOrigins.light) ? shade : null,
      floor: roomLighting.livingLevel.value > 0 || roomLighting.tvLevel.value > 0 ? floor : null,
    };
    if (speakerPlaying && speaker.visible) {
      const points = speakerCueBounds.map(point => point.clone().applyMatrix4(speaker.matrixWorld));
      clearance.speaker = viewportBounds(points, camera, viewWidth, viewHeight);
    }
    if (viewer) clearance.table = table;
    if (!manualView) {
      for (const [id, { slot }] of insetButtons) {
        const area = slots[slot];
        if (area) clearance[`inset:${id}`] = { ...area, right: area.left + area.width, bottom: area.top + area.height };
      }
    }
    for (const [id, label] of labels) {
      label.classList.toggle("anchored", inline && Object.hasOwn(anchors, id) && (inlineDevices || id === "entrance"));
    }
    const markers = Array.from(labels).flatMap(([id, label]) => {
      if (!Object.hasOwn(anchors, id) || (!inlineDevices && id !== "entrance") || !label.offsetWidth) return [];
      const focused = presentation.get(id)?.focused;
      return [{ id, label, focused, required: focused || label.hasAttribute("data-required"),
        ...anchors[id], width: label.offsetWidth, height: label.offsetHeight }];
    });
    const layout = viewer ? layoutViewerLabels : layoutHouseLabels;
    const labelPositions = inline ? layout(markers, viewWidth, viewHeight, clearance) : [];
    const placed = new Set(labelPositions.map(({ label }) => label));
    for (const { id, label, required } of markers) {
      label.classList.toggle("anchored", placed.has(label));
      label.classList.toggle("unplaced", inline && !viewer && !required && !placed.has(label));
      label.classList.toggle("theme", !viewer && deviceReading(id)?.theme === true);
    }
    for (const { label, x, y, left, right, top, bottom, height } of labelPositions) {
      label.style.left = `${left}px`;
      label.style.top = `${top}px`;
      if (viewer) {
        const startX = THREE.MathUtils.clamp(x, left, right);
        const startY = THREE.MathUtils.clamp(y, top, bottom);
        label.style.setProperty("--leader-x", `${startX - left}px`);
        label.style.setProperty("--leader-top", `${startY - top}px`);
        label.style.setProperty("--leader-length", `${Math.hypot(x - startX, y - startY)}px`);
        label.style.setProperty("--leader-angle", `${Math.atan2(y - startY, x - startX)}rad`);
        continue;
      }
      const crosses = Object.values(clearance).some((area) => area && x >= area.left && x <= area.right &&
        Math.min(top, y) < area.bottom && Math.max(bottom, y) > area.top);
      const length = x < left || x > right || crosses ? 0 : Math.max(top - y, y - bottom, 0);
      label.style.setProperty("--leader-x", `${x - left}px`);
      label.style.setProperty("--leader-top", `${Math.min(y - top, height)}px`);
      label.style.setProperty("--leader-height", `${length}px`);
    }
  }

  function setMarkers(root, { placeDevices = true } = {}) {
    const epoch = root.dataset?.worldEpoch;
    const revision = Number(root.dataset?.worldRevision);
    if (epoch === markerEpoch && revision < markerRevision) return;
    inlineDevices = placeDevices;
    const devices = [...root.querySelectorAll("[data-device][data-values]")];
    labels = new Map(devices.map((node) => [node.dataset.device, node]));
    const entrance = root.querySelector("#entrance-observations");
    const facts = [...entrance?.querySelectorAll?.("[data-signal]") ?? []];
    const signals = facts.map(({ dataset }) => dataset.signal);
    entranceSignals = new Map(facts.filter(({ dataset }) => Number.isFinite(Number(dataset.changeOrder)))
      .map(({ dataset }) => [Number(dataset.changeOrder), dataset.signal]));
    const inventory = devices.map(({ dataset }) => deviceFromMarker(dataset));
    // Older demo profiles report the entrance styler in the living room.
    const stylerPlacement = timelineInsets && inventory.find(device =>
      device.id === DEVICE_MODELS.styler.id && device.type === "styler" && device.zone === "living_room");
    if (stylerPlacement) Object.assign(stylerPlacement, { zone: "entrance", roomLabel: ROOM_NAMES.entrance });
    setInventory(inventory, entrance ? ROOM_NAMES.entrance : undefined);
    if (epoch !== markerEpoch) {
      actions.clear();
      insetQueue.clear();
      episodeHistory = undefined;
      episodeOrder = 0;
      orderRows = [];
      episodeMarks = [];
      orderWidth = undefined;
      if (previousObservation) closeSelection();
    }
    markerEpoch = epoch;
    markerRevision = revision;
    observedValues = new Map(devices.map(({ dataset }) => {
      const values = JSON.parse(dataset.values);
      if (dataset.displayBrightness !== undefined) values.display_brightness = Number(dataset.displayBrightness);
      return [dataset.device, values];
    }));
    if (entrance) labels.set("entrance", entrance);
    const observation = compareObservations(previousObservation, {
      epoch, revision, entrance: signals, entranceOrder: Number(facts[0]?.dataset.changeOrder) || undefined,
      devices: devices.map(node => {
        const { device: id, observation, jobId, changeOrder } = node.dataset;
        const status = observation ?? node.querySelector(".home-device")?.dataset.observation ?? "current";
        const { beforeContent, afterContent, beforeKelvin } = node.dataset;
        return { id, room: placements.get(id).zone, current: status === "current", jobId,
          order: Number(changeOrder) || undefined, values: observedValues.get(id), content: describeDevice(id).observed,
          transition: afterContent === undefined ? undefined : {
            before: beforeContent, after: afterContent, beforeKelvin: beforeKelvin === undefined ? undefined : Number(beforeKelvin),
          } };
      }),
    });
    const packageArrived = !timelineInsets && previousObservation?.epoch === epoch && !parcel.visible &&
      signals.includes("package");
    previousObservation = observation.state;
    insetQueue.retain(new Set(labels.keys()));
    const history = root.dataset?.episodeChanges;
    if (history !== undefined) {
      syncEpisode(history);
    } else {
      insetQueue.add(observation.changes.map(change => insetEntry(change)));
    }
    syncInsets();
    personNames = JSON.parse(root.dataset?.personNames ?? "[]");
    personControls = new Map(devices.filter(({ dataset }) => dataset.personActions)
      .map(({ dataset }) => [dataset.device, {
        target: dataset.personTarget,
        choices: JSON.parse(dataset.personActions),
      }]));
    renderReadings();
    setWallpaper(labels.get(primaryIds.get("display")));
    for (const id of labels.keys()) decorateDeviceLabel(id, presentation.get(id));
    const arrival = entrance?.dataset.guestArrival;
    setEntrance({
      ...entrancePresentation(signals),
      guests: arrival ? { arrival, count: entrance.dataset.guestCount } : null,
    });
    if (packageArrived) setDeliveryMoment(facts.find(({ dataset }) => dataset.signal === "package")?.dataset.changeOrder);
    people.setActions(new Map(devices.filter(({ dataset }) => dataset.personAt)
      .map(({ dataset }) => [dataset.device,
        { at: dataset.personAt, kind: dataset.personFigure, place: placements.get(dataset.device) }])));
    syncDeviceButtons();
    queue();
  }

  function insetEntry(change, number) {
    const signal = change.id === "entrance" ? entranceSignals.get(change.order) : undefined;
    const { name, observed, room, roomLabel, person } = signal === "presence"
      ? { name: "손님", room: "living_room", roomLabel: ROOM_NAMES.living_room, observed: "손님 있음" } : describeDevice(change.id);
    const type = placements.get(change.id)?.type;
    const parts = insetTransition(change, type, observed);
    const stripParts = type === "fridge" && (change.beforeNotice || change.afterNotice)
      ? insetTransition({
        before: compactFridgeReading(change.before, change.beforeNotice),
        after: compactFridgeReading(change.after, change.afterNotice),
      }, type, observed) : parts;
    const reading = observedValues.get(change.id);
    const cleaningRoom = change.id === primaryIds.get("cleaner") && reading && running(reading)
      ? cleanerZone(reading.clean?.room) : undefined;
    const location = rooms.get(cleaningRoom)?.name || roomLabel || rooms.get(room)?.name;
    const detail = [name, location !== name && location, person].filter(Boolean).join(" · ");
    return { id: change.id, name, parts, stripParts, detail, number, order: change.order, signal, at: change.at };
  }

  function syncEpisode(history) {
    if (history === episodeHistory) return;
    const { episode, entries } = JSON.parse(history);
    if (episode !== episodeId) {
      insetQueue.clear();
      episodeOrder = 0;
      episodeMarks = [];
      episodeId = episode;
    }
    episodeHistory = history;
    const latest = new Map();
    orderRows = entries.map((change, index) => {
      const entry = insetEntry(change, index + 1);
      if (change.order > episodeOrder) insetQueue.add([entry]);
      latest.set(entry.id, entry);
      return entry;
    });
    episodeOrder = entries.at(-1)?.order ?? 0;
    const previous = new Map(episodeMarks.map(mark => [mark.id, mark]));
    const since = performance.now();
    episodeMarks = [...latest.values()].map(({ id, number }) => {
      const mark = previous.get(id);
      return mark?.number === number ? mark : { id, number, since };
    });
    orderWidth = undefined;
  }

  function layoutOrderStrip() {
    if (timelineInsets) return;
    if (orderWidth === viewWidth) return;
    orderWidth = viewWidth;
    orderStrip.hidden = !orderRows.length;
    if (orderStrip.hidden) {
      orderStrip.replaceChildren();
    } else {
      const collapsed = document.createElement("span");
      collapsed.className = "house-order-collapsed";
      const rows = orderRows.map(({ id, number, at, name, stripParts }) => {
        const row = document.createElement("span");
        const badge = document.createElement("span");
        const time = document.createElement("time");
        const caption = document.createElement("span");
        row.className = "house-order-entry";
        badge.className = "house-order-number";
        badge.textContent = orderNumber(number);
        time.textContent = at;
        caption.className = "house-order-caption";
        caption.textContent = [id !== "entrance" && name, stripParts.join(CAPTION_ARROW)].filter(Boolean).join(" ");
        row.title = `${at} ${caption.textContent}`;
        row.append(badge, time, caption);
        return row;
      });
      const show = hidden => {
        collapsed.textContent = `+${hidden}`;
        collapsed.setAttribute("aria-label", `이전 변경 ${hidden}건`);
        orderStrip.replaceChildren(...(hidden ? [collapsed] : []), ...rows.slice(hidden));
        return orderStrip.scrollHeight <= orderStrip.clientHeight;
      };
      if (!show(0)) {
        let low = 1, high = rows.length - 1;
        while (low < high) {
          const middle = Math.floor((low + high) / 2);
          if (show(middle)) high = middle;
          else low = middle + 1;
        }
        show(low);
      }
    }
    stage.style.setProperty("--house-order-height", `${orderStrip.hidden ? 0 : orderStrip.offsetHeight}px`);
    fitDirty = true;
  }

  function renderReadings(instantId) {
    const visible = new Map(observedValues);
    for (const [id, action] of actions) {
      if (visible.has(id) && action.values && (action.pending || action.revision > markerRevision)) {
        visible.set(id, action.values);
      }
    }
    update(visible, instantId);
  }

  function setPersonActionClient(client) {
    if (actAsPerson === client) return;
    actAsPerson = client;
    if (client) personPanel ??= createPersonPanel(stage, runPersonAction);
    syncDeviceButtons();
  }

  async function runPersonAction(id, person, choice) {
    if (!actAsPerson || actions.get(id)?.pending) return;
    const current = deviceReading(id)?.values ?? observedValues.get(id);
    const action = {
      pending: true, message: "집 상태 확인 중…", label: choice.label,
      values: optimisticReading(current, choice),
    };
    actions.set(id, action);
    renderReadings(id);
    syncChangeMarkers();
    try {
      const snapshot = await actAsPerson({ target: personControls.get(id).target, person, control: choice.key });
      const reading = snapshot.devices.find(device => device.logical_id === id);
      if (snapshot.world_epoch !== markerEpoch || !Number.isSafeInteger(snapshot.world_revision) ||
          !reading?.available || reading.observation !== "current") throw new Error("World read-back unavailable");
      action.revision = snapshot.world_revision;
      action.values = { ...reading.values };
      if (reading.display_brightness !== undefined) action.values.display_brightness = reading.display_brightness;
      const matches = Object.entries(choice.values).every(([key, value]) =>
        JSON.stringify(reading.values[key]) === JSON.stringify(value)) &&
        (!choice.start || reading.values.job_status === "running");
      if (!matches) action.label = "";
      action.message = matches ? "집 상태를 확인했어요." : "선택한 동작을 확인하지 못했어요.";
    } catch {
      action.values = undefined;
      action.message = "집 상태를 확인하지 못했어요.";
    } finally {
      if (actions.get(id) === action) {
        action.pending = false;
        renderReadings(id);
        syncChangeMarkers();
      }
    }
  }

  function describeDevice(id) {
    const label = labels.get(id);
    if (id === "entrance") {
      return { name: ROOM_NAMES.entrance, room: "entrance",
        observed: label?.querySelector("#entrance-summary")?.textContent.trim() };
    }
    const observed = label?.querySelector(".observation-warning")?.textContent.trim() ||
      label?.dataset.observedContent || label?.querySelector(".device-value")?.textContent.trim();
    const tile = label?.querySelector(".home-device");
    const legacyPerson = !label?.dataset.changeOrder && tile?.dataset.change === "person"
      ? tile.querySelector(".change-marker")?.textContent.trim() : undefined;
    const person = label?.dataset.insetPerson || legacyPerson;
    const { name, zone, roomLabel } = placements.get(id) ?? deviceFromMarker({ device: id });
    return { name, observed, person, room: zone, roomLabel, ...describeChange?.(id) };
  }

  function syncChangeMarkers() {
    insetLayer.hidden = Boolean(manualView);
    for (const [id, button] of changeButtons) {
      const { name } = describeDevice(id);
      const expanded = selectedChange === id;
      const label = expanded ? "집 전체 보기" : "조작 보기";
      button.setAttribute("aria-label", `${name} · ${label}`);
      button.setAttribute("aria-expanded", String(expanded));
      button.hidden = Boolean(manualView && !expanded);
    }
    if (selectedChange) {
      const { name, observed, roomLabel } = describeDevice(selectedChange);
      const title = roomLabel ? `${roomLabel} ${name}` : name;
      const action = actions.get(selectedChange);
      const current = action?.pending || action?.revision > markerRevision ? action.label : observed;
      changeDetail.textContent = `${title} · ${current || "상태 보기"}`;
      const controls = personControls.get(selectedChange);
      if (actAsPerson && personNames.length && controls) {
        personPanel.open(selectedChange, title, personNames, controls.choices);
        personPanel.sync(action);
      } else personPanel?.close();
    }
  }

  function showChangeMarkers(ids, describe) {
    describeChange = describe;
    sampleSelections = new Set(ids);
    syncDeviceButtons();
  }

  function syncDeviceButtons() {
    const next = new Set([...sampleSelections,
      ...(actAsPerson && personNames.length ? personControls.keys() : [])].filter(id => models.has(id)));
    if (selectedChange && !models.has(selectedChange) && !labels.has(selectedChange)) closeSelection();

    let layoutChanged = false;
    for (const [id, button] of changeButtons) {
      if (next.has(id)) continue;
      button.remove();
      changeButtons.delete(id);
      layoutChanged = true;
    }
    for (const id of next) {
      if (changeButtons.has(id)) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "house-change-marker";
      button.addEventListener("keydown", keepSpaceForButton);
      button.addEventListener("click", () => selectChange(id, button));
      changeButtons.set(id, button);
      changeLayer.append(button);
      layoutChanged = true;
    }
    syncChangeMarkers();
    if (layoutChanged && changeButtons.size) queue();
  }

  function clearChangeMarkers() {
    closeSelection();
    showChangeMarkers([]);
  }

  function onMarker(callback) {
    markerListener = callback;
  }

  function escapeChange(event) {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    const button = selectionButton;
    closeSelection();
    button?.focus({ preventScroll: true });
  }

  function selectChange(id, button, signal) {
    if (id === selectedChange) {
      closeSelection();
      button?.focus({ preventScroll: true });
      return;
    }
    const { view, room } = describeDevice(id);
    startSelection();
    selectedRoom = undefined;
    selectedChange = id;
    selectionButton = button;
    syncRoomButtons();
    syncChangeMarkers();
    changeDetail.hidden = false;
    if (actAsPerson && personNames.length && personControls.has(id)) personPanel.focus();
    else if (button?.className === "house-inset") changeDetail.focus({ preventScroll: true });
    moveCamera(view ?? closeView(id, room, signal));
    markerListener?.(id);
  }

  function closeView(id, zone, signal) {
    if (signal === "presence") {
      const center = people.guestCenter();
      if (!center) return GUEST_VIEW;
      const move = ([x, y, z]) => [x + center.x - GUEST_CENTER[0], y, z + center.z - GUEST_CENTER[2]];
      return { aim: move(GUEST_VIEW.aim), eye: move(GUEST_VIEW.eye), zoom: GUEST_VIEW.zoom };
    }
    const device = placements.get(id);
    const room = rooms.get(zone);
    if (!room) return;
    if (!device) {
      const fallback = deviceFromMarker({ device: id });
      const anchor = LABEL_ANCHORS[id];
      return anchor ? deviceView({ ...fallback, anchor, offset: [0, 0, 0] }, room) : roomView(zone);
    }
    if (device.type === "cleaner" && jobRunning && primaryIds.get("cleaner") === id) {
      const view = deviceView(device, room);
      const offset = [cleaner.position.x - dock.x, 0, cleaner.position.z - dock.z];
      return { ...view, aim: view.aim.map((v, i) => v + offset[i]),
        eye: view.eye.map((v, i) => v + offset[i]) };
    }
    return deviceView(device, room);
  }

  function setInsetOrders(orders, earlier, { reserveSpace = true } = {}) {
    if (!timelineInsets) return;
    if (reserveInsetSpace !== reserveSpace) {
      reserveInsetSpace = reserveSpace;
      fitDirty = true;
      queue();
    }
    if (JSON.stringify([orders, earlier]) === JSON.stringify([insetOrders, earlierInsetOrders])) return;
    insetOrders = orders;
    earlierInsetOrders = earlier;
    syncInsets();
    queue();
  }

  function syncInsets() {
    const available = new Map((episodeHistory === undefined ? [...insetQueue.values()] : orderRows)
      .map(entry => [entry.order, entry]));
    const cardsFor = orders => [...new Map([...orders].sort((a, b) => a - b)
      .map(order => available.get(order)).filter(entry => entry && labels.has(entry.id))
      .map(entry => [entry.id, entry])).values()].slice(-INSET_LIMIT);
    const previousCount = earlierInsetOrders?.reduce((total, orders) => total + cardsFor(orders).length, 0);
    const entries = insetOrders === null ? [...insetQueue.values()] : cardsFor(insetOrders)
      .map((entry, index) => previousCount === undefined ? entry : { ...entry, number: previousCount + index + 1 });
    if (!reserveInsetSpace && entries.length !== insetButtons.size) fitDirty = true;
    const ids = new Set(entries.map(({ id }) => id));
    for (const [id, { button }] of insetButtons) {
      if (ids.has(id)) continue;
      button.remove();
      insetButtons.delete(id);
    }
    for (const [slot, entry] of entries.entries()) {
      const { id, parts, detail } = entry;
      const value = parts.join(CAPTION_ARROW);
      if (!insetButtons.has(id)) {
        const button = document.createElement("button");
        const caption = document.createElement("span");
        const number = document.createElement("span");
        const valueLine = document.createElement("span");
        const personLine = document.createElement("span");
        button.className = "house-inset";
        button.type = "button";
        caption.className = "house-inset-caption";
        number.className = "house-inset-number";
        number.setAttribute("aria-hidden", "true");
        valueLine.className = "house-inset-value";
        personLine.className = "house-inset-person";
        caption.append(valueLine, personLine);
        button.append(caption, number);
        button.addEventListener("keydown", keepSpaceForButton);
        button.addEventListener("click", () => selectChange(id, button, insetButtons.get(id)?.entry.signal));
        insetButtons.set(id, { button, number, valueLine, personLine });
      }
      const inset = insetButtons.get(id);
      const { button, number, valueLine, personLine } = inset;
      const current = insetLayer.children[slot];
      if (button !== current) insetLayer.insertBefore(button, current ?? null);
      inset.slot = slot;
      number.textContent = orderNumber(entry.number ?? slot + 1);
      if (inset.entry !== entry) {
        inset.since = performance.now();
        valueLine.textContent = value;
      }
      inset.entry = entry;
      if (personLine.textContent !== detail) personLine.textContent = detail;
      button.title = [value, detail].filter(Boolean).join("\n");
      button.setAttribute("aria-label", [detail, value, "자세히 보기"].filter(Boolean).join(" · "));
    }
  }

  document.fonts?.addEventListener?.("loadingdone", () => {
    for (const inset of insetButtons.values()) inset.captionWidth = undefined;
    orderWidth = undefined;
    fitDirty = true;
    queue();
  });

  function fitInsetValue(line, parts) {
    line.textContent = parts.join(CAPTION_ARROW);
    const overflows = () => line.scrollWidth > line.clientWidth;
    if (!overflows()) return;

    // Keep both sides of a transition visible when either reading is long.
    const characters = parts.map(part => Array.from(part));
    const shorten = limit => parts.map((part, index) => {
      const letters = characters[index];
      return letters.length > limit ? `${letters.slice(0, limit).join("").trimEnd()}…` : part;
    }).join(CAPTION_ARROW);
    let fits = 1, exceeds = Math.max(...characters.map(part => part.length));
    line.textContent = shorten(fits);
    if (overflows()) {
      line.textContent = "…";
      return;
    }
    while (exceeds - fits > 1) {
      const limit = Math.floor((fits + exceeds) / 2);
      line.textContent = shorten(limit);
      if (overflows()) exceeds = limit;
      else fits = limit;
    }
    line.textContent = shorten(fits);
  }

  function drawInsetMarks(now) {
    const shown = manualView ? [] : !timelineInsets && episodeHistory !== undefined ? episodeMarks :
      [...insetButtons.values()].map(({ entry, slot, since }) => slots[slot]
        ? { id: entry.id, signal: entry.signal, number: entry.number ?? slot + 1, since } : undefined);
    while (insetMarks.length < shown.length) insetMarks.push(createFloorMark());
    let glowing = false;
    for (const [index, mark] of insetMarks.entries()) {
      const change = shown[index];
      const place = placements.get(change?.id);
      const entrance = episodeHistory !== undefined && change?.id === "entrance" && rooms.get("entrance");
      const pointsToParcel = timelineInsets && entrance && parcel.visible && change.signal === "package";
      const pointsToGuests = change?.signal === "presence";
      const guestCenter = pointsToGuests ? people.guestCenter() : undefined;
      const anchor = pointsToGuests ? (guestCenter ? [guestCenter.x, GUEST_ANCHOR[1], guestCenter.z] : GUEST_ANCHOR) :
        pointsToParcel ? parcel.getWorldPosition(floorPoint).toArray() :
        place?.type === "cleaner" && primaryIds.get("cleaner") === place.id
          ? cleanerAnchor() : place?.anchor ?? (entrance && roomCenter(entrance, 0));
      mark.root.visible = Boolean(anchor) && !timelineInsets;
      mark.number.hidden = !anchor;
      if (!anchor) continue;
      mark.number.textContent = orderNumber(change.number);
      const [x, y, z] = anchor;
      const overviewHeight = place?.type === "boiler" && place.offset ? y : .097;
      const height = pointsToParcel ? y + .455 : pointsToGuests ? y
        : timelineInsets ? Math.max(.45, y - .16) : overviewHeight;
      mark.root.position.set(x, height, z);
      floorPoint.copy(mark.root.position).project(camera);
      mark.number.style.left = `${(floorPoint.x + 1) * viewWidth / 2}px`;
      mark.number.style.top = `${(1 - floorPoint.y) * viewHeight / 2 - (timelineInsets ? 30 : 0)}px`;
      if (timelineInsets) continue;
      const progress = Math.max(0, now - change.since) / INSET_GLOW_MS;
      const pulse = !motion.matches && progress < 1 ? Math.sin(progress * Math.PI) : 0;
      mark.glow.opacity = .48 * pulse;
      mark.halo.visible = pulse > 0;
      glowing ||= !motion.matches && progress < 1;
    }
    return glowing;
  }

  function nowPlaying(id) {
    const values = deviceReading(id)?.values ?? observedValues.get(id);
    if (!values || !speakerState(values).playing) return;
    const metadata = values.play_music === observedValues.get(id)?.play_music ? labels.get(id)?.dataset : undefined;
    if (metadata?.nowPlaying) {
      const { name, artists, cover_url } = JSON.parse(metadata.nowPlaying);
      return { name: artists ? `${name}${CAPTION_SEPARATOR}${artists}` : name, cover: cover_url, resolved: true };
    }
    const result = metadata?.speakerTrack ? JSON.parse(metadata.speakerTrack) : undefined;
    const name = result?.name || values.play_music || values.play?.playlist;
    if (name?.trim()) return { name, cover: result?.cover_url, resolved: Boolean(result?.name) };
  }

  function drawSpeakerTag(track) {
    const id = primaryIds.get("speaker");
    const node = speakerTag.node;
    speakerTag.render(!manualView && track);
    if (node.hidden) return;
    const { x, y } = project(id);
    const width = node.offsetWidth, height = node.offsetHeight, gap = 8;
    const clamp = THREE.MathUtils.clamp;
    const centerX = x * viewWidth, centerY = y * viewHeight;
    const right = centerX + 14, left = centerX - width - 14;
    const middle = clamp(centerY - height / 2, gap, viewHeight - height - gap);
    const lower = clamp(centerY + 14, gap, viewHeight - height - gap);
    const position = [[right, middle], [left, middle], [centerX - width / 2, lower]]
      .map(([x, y]) => [clamp(x, gap, viewWidth - width - gap), y])
      .find(([x, y]) => !slots.some(area => x < area.left + area.width + gap && x + width + gap > area.left &&
        y < area.top + area.height + gap && y + height + gap > area.top));
    const [tagX, tagY] = position ?? [clamp(right, gap, viewWidth - width - gap), middle];
    Object.assign(node.style, { left: `${tagX}px`, top: `${tagY}px` });
  }

  function drawInsets(track) {
    if (!insetButtons.size || manualView) return;
    renderer.setScissorTest(true);
    renderer.setClearColor("#ece6d9", 1);
    for (const [id, inset] of insetButtons) {
      const { button, slot, valueLine } = inset;
      const area = slots[slot];
      const view = closeView(id, describeDevice(id).room, inset.entry.signal);
      button.hidden = !area || !view;
      if (button.hidden) continue;
      const { left, top, width, height } = area;
      Object.assign(button.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
      if (width !== inset.captionWidth || inset.entry !== inset.fittedEntry) {
        fitInsetValue(valueLine, inset.entry.parts);
        inset.captionWidth = width;
        inset.fittedEntry = inset.entry;
      }
      // Viewport coordinates use stage pixels and WebGL's bottom-left origin.
      const imageWidth = width - 12, imageHeight = height - 7 - INSET_CAPTION_HEIGHT;
      const viewport = [left + 6, viewHeight - top - 6 - imageHeight, imageWidth, imageHeight];
      const aspect = imageWidth / imageHeight;
      const { type, modelKey = type } = placements.get(id) ?? {};
      if (type === "speaker") {
        if (!inset.nowPlaying) {
          inset.nowPlaying = createNowPlaying("house-inset-track");
          button.append(inset.nowPlaying.node);
        }
        inset.nowPlaying.render(id === primaryIds.get("speaker") ? track : nowPlaying(id));
      }
      const framing = Object.hasOwn(INSET_VIEWS, modelKey) && INSET_VIEWS[modelKey];
      const anchor = framing && models.get(id)?.getObjectByName(framing.anchor);
      if (anchor) {
        const { width: framingWidth = framing.height * aspect, aimOffset = [0, 0, 0],
          eyeOffset = [.35, 1.35, 12] } = framing;
        const aim = anchor.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(...aimOffset));
        const direction = new THREE.Vector3(...eyeOffset);
        if (type === "styler" || type === "boiler") direction.applyQuaternion(models.get(id).quaternion);
        const eye = aim.clone().add(direction);
        const zoom = 2 * Math.max(5.35 * aspect, 7.56) / framingWidth;
        orientHouseCamera(insetCamera, eye, aim, zoom, aspect);
      } else {
        orientHouseCamera(insetCamera, new THREE.Vector3(...view.eye), new THREE.Vector3(...view.aim),
          view.zoom * (inset.entry.signal === "presence" ? 1 : id === "entrance" ? 1.28 : 1.45), aspect);
      }
      renderer.setViewport(...viewport);
      renderer.setScissor(...viewport);
      renderer.render(scene, insetCamera);
    }
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, viewWidth, viewHeight);
    renderer.setClearColor(0, 0);
  }

  const ray = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  renderer.domElement?.addEventListener("click", event => {
    const { left, top, width, height } = renderer.domElement.getBoundingClientRect();
    pointer.set((event.clientX - left) * 2 / width - 1, 1 - (event.clientY - top) * 2 / height);
    ray.setFromCamera(pointer, camera);
    const candidates = manualView ? [models.get(selectedChange)].filter(Boolean) : [...models.values()];
    const hit = ray.intersectObjects(candidates.filter(model => model.visible))[0];
    if (!hit) return;
    let model = hit.object;
    while (model && models.get(model.name) !== model) model = model.parent;
    if (model) selectChange(model.name, changeButtons.get(model.name) ?? insetButtons.get(model.name)?.button);
  });

  function placeChangeMarkers() {
    const size = 26;
    if (selectedChange) {
      const roomAnchor = roomView(describeDevice(selectedChange).room)?.aim ?? OVERVIEW.aim;
      personPanel?.place(project(selectedChange, roomAnchor), viewWidth, viewHeight);
    }
    const boxes = [...changeButtons].flatMap(([id, button]) => {
      if (button.hidden) return [];
      const roomAnchor = Object.hasOwn(LABEL_ANCHORS, id) ? undefined
        : roomView(describeDevice(id).room)?.aim ?? OVERVIEW.aim;
      const { x, y } = project(id, roomAnchor);
      const outside = x < 0 || x > 1 || y < 0 || y > 1;
      button.style.visibility = outside ? "hidden" : "";
      if (outside) return [];
      // The layout function places labels just above an anchor.
      return [{ id, button, x: x * viewWidth, y: y * viewHeight + size, width: size, height: size, required: true }];
    });
    for (const { button, left, top } of layoutHouseLabels(boxes, viewWidth, viewHeight, {})) {
      button.style.left = `${left}px`;
      button.style.top = `${top}px`;
    }
  }

  function syncViewport() {
    const width = stage.clientWidth, height = stage.clientHeight;
    if (!width || !height) return false;
    const scale = stage.getBoundingClientRect().width / width;
    const ratio = Math.min(devicePixelRatio * scale, 1.5);
    if (width === viewWidth && height === viewHeight && ratio === renderer.getPixelRatio()) return false;
    viewWidth = width;
    viewHeight = height;
    fitDirty = true;
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height, false);
    return true;
  }

  function resize() {
    syncViewport();
    queue();
  }

  function roomView(zone) {
    const room = rooms.get(zone);
    if (!room) return;
    if (room.secondary) return secondaryRoomView(room, zone);
    const { eye, aim, zoom } = HOUSE_ROOM_VIEWS[zone];
    return { eye: [eye[0] + room.shift, ...eye.slice(1)], aim: [aim[0] + room.shift, ...aim.slice(1)], zoom };
  }

  function clearDeviceSelection() {
    if (!selectedChange) return;
    selectedChange = undefined;
    personPanel?.close();
    changeDetail.hidden = true;
    changeDetail.textContent = "";
    syncChangeMarkers();
    markerListener?.(null);
  }

  function startSelection() {
    manualView = true;
    syncChangeMarkers();
    stage.ownerDocument.addEventListener("keydown", escapeChange);
  }

  function closeSelection() {
    if (!manualView) return;
    clearDeviceSelection();
    selectedRoom = undefined;
    manualView = false;
    selectionButton = undefined;
    syncChangeMarkers();
    stage.ownerDocument.removeEventListener("keydown", escapeChange);
    syncRoomButtons();
    moveCamera();
  }

  function selectRoom(zone) {
    const view = roomView(zone);
    if (!view || zone === selectedRoom) {
      closeSelection();
      return;
    }
    startSelection();
    clearDeviceSelection();
    selectedRoom = zone;
    syncRoomButtons();
    moveCamera(view);
  }

  function focus(setting, { instant = false } = {}) {
    if (setting) startSelection();
    else closeSelection();
    clearDeviceSelection();
    selectedRoom = undefined;
    syncRoomButtons();
    moveCamera(setting, { duration: instant ? 0 : HOUSE_CAMERA_MOVE });
  }

  function moveCamera(setting = OVERVIEW, { duration = HOUSE_CAMERA_MOVE, now = performance.now() } = {}) {
    sampleCamera(now);
    cameraSetting = setting;
    transition = {
      fromEye: currentCamera.toArray(), fromAim: currentTarget.toArray(),
      fromZoom: zoom, fromFit: overviewFit, start: now, duration: motion.matches ? 0 : duration,
    };
    sampleCamera(now);
    queue();
  }

  function sampleCamera(now) {
    const { eye, aim, zoom: targetZoom } = cameraSetting;
    const fit = Number(cameraSetting === OVERVIEW);
    const lerp = THREE.MathUtils.lerp;
    const t = transition?.duration && !motion.matches ? cameraEase((now - transition.start) / transition.duration) : 1;
    if (t === 1) {
      currentCamera.fromArray(eye);
      currentTarget.fromArray(aim);
      zoom = targetZoom;
      overviewFit = fit;
      transition = undefined;
    } else {
      currentCamera.set(...eye.map((value, i) => lerp(transition.fromEye[i], value, t)));
      currentTarget.set(...aim.map((value, i) => lerp(transition.fromAim[i], value, t)));
      zoom = lerp(transition.fromZoom, targetZoom, t);
      overviewFit = lerp(transition.fromFit, fit, t);
    }
  }

  function updateCleanerMotion() {
    const active = cleanerRunning && cleaningMoment;
    if (active && !jobRunning) cleanSince = performance.now();
    jobRunning = active;
    vacuumLed.emissiveIntensity = active ? 1.7 : .3;
    if (!active) {
      cleaner.position.copy(dock);
      cleaningTrail.forEach(dot => { dot.visible = false; });
    }
  }

  function setCleaningMoment(enabled) {
    if (enabled === cleaningMoment) return;
    cleaningMoment = enabled;
    updateCleanerMotion();
    invalidateObjects();
  }

  function setGuestDeparture(departure) {
    if (departure?.id === departureId) return;
    departureId = departure?.id;
    departureStartedAt = undefined;
    const now = performance.now();
    if (departure && !motion.matches) {
      departureStartedAt = now;
      people.setGuests(departure.arrival, departure.count, now, true);
    } else {
      people.setGuests(undefined, 0, now);
      entranceDoor.rotation.y = 0;
    }
    invalidateObjects();
  }

  function setEntrance(observation) {
    const { packagePresent, signal, guests } = observation;
    if (!departureId && Object.hasOwn(observation, "guests")) {
      const count = Number(guests?.count ?? 3);
      people.setGuests(guests?.arrival, Number.isSafeInteger(count) && count >= 0 ? count : 3, performance.now());
    }
    if (packagePresent === undefined || (packagePresent === parcel.visible && signal === entranceSignal)) return;
    entranceSignal = signal;
    parcel.visible = packagePresent;
    if (!packagePresent) setDeliveryMoment(null);
    // The door lock lights green only on its own signal (door_lock.opened), not on a parcel.
    entrySignal.emissive.set("#5fe08f");
    entrySignal.emissiveIntensity = signal === "door" ? 1.4 : 0;
    renderer.shadowMap.needsUpdate = true;
    queue();
  }

  function setDeliveryMoment(moment) {
    if (moment === deliveryMoment || (moment != null && !parcel.visible)) return;
    deliveryMoment = moment;
    deliveryStartedAt = moment == null || motion.matches ? undefined : performance.now();
    if (deliveryStartedAt === undefined) drawDelivery(1);
    queue();
  }

  function drawDelivery(progress) {
    const { angle, y, z } = deliveryPose(progress);
    entranceDoor.rotation.y = angle;
    parcel.position.set(PARCEL_X, y, z);
    renderer.shadowMap.needsUpdate = true;
  }

  function queue() {
    readyAt = performance.now() + 1350;
    if (!request) request = requestAnimationFrame(frame);
  }

  function fitOverview() {
    const outline = [...rooms.values()].flatMap(room => [
      ...boxCorners(room.x, [-.43, .075], room.z),
      ...boxCorners(room.x, [2.72], [room.z[0] + .125]),
    ]);
    if (rooms.has("entrance")) outline.push(new THREE.Vector3(-6.72, 2.72, -.655));
    const partition = secondaryGeometry.get("utility")?.getObjectByName("utility_partition");
    if (partition) {
      const { min, max } = new THREE.Box3().setFromObject(partition);
      outline.push(...boxCorners([min.x, max.x], [min.y, max.y], [min.z, max.z]));
    }
    scene.updateMatrixWorld(true);
    for (const model of models.values()) {
      if (!model.visible) continue;
      const { min, max } = new THREE.Box3().setFromObject(model);
      if (min.x <= max.x) outline.push(...boxCorners([min.x, max.x], [min.y, max.y], [min.z, max.z]));
    }
    orientHouseCamera(fitCamera, new THREE.Vector3(...OVERVIEW.eye), new THREE.Vector3(...OVERVIEW.aim), 1,
      viewWidth / viewHeight);
    fitViewerCamera(fitCamera, viewWidth, viewHeight, outline);
    const rect = stage.getBoundingClientRect();
    const scale = rect.width / viewWidth || 1;
    const hud = [orderStrip, ...roomButtons.values()].flatMap(node => {
      const bounds = node?.getBoundingClientRect?.();
      return bounds?.width ? [{
        left: (bounds.left - rect.left) / scale, right: (bounds.right - rect.left) / scale,
        top: (bounds.top - rect.top) / scale, bottom: (bounds.bottom - rect.top) / scale,
      }] : [];
    });
    const layout = insetLayout(viewWidth, viewHeight, outline.map(point => {
      const { x, y } = point.clone().project(fitCamera);
      return { x: (x + 1) * viewWidth / 2, y: (1 - y) * viewHeight / 2 };
    }), hud, reserveInsetSpace ? INSET_LIMIT : insetButtons.size, timelineInsets);
    slots = layout.slots.sort((a, b) => a.top - b.top || a.left - b.left);
    if (layout.scale !== 1 || layout.shift) {
      const width = (fitCamera.right - fitCamera.left) / layout.scale;
      const height = (fitCamera.top - fitCamera.bottom) / layout.scale;
      const x = (fitCamera.left + fitCamera.right) / 2 - layout.shift * width / viewWidth;
      const y = (fitCamera.top + fitCamera.bottom) / 2;
      Object.assign(fitCamera, { left: x - width / 2, right: x + width / 2,
        top: y + height / 2, bottom: y - height / 2 });
      fitCamera.updateProjectionMatrix();
    }
    fitDirty = false;
  }

  function orient() {
    orientHouseCamera(camera, currentCamera, currentTarget, zoom, viewHeight ? viewWidth / viewHeight : 1);
    if (fitDirty && viewWidth && viewHeight) fitOverview();
    if (overviewFit && viewWidth && viewHeight) {
      for (const edge of ["left", "right", "top", "bottom"]) {
        camera[edge] = THREE.MathUtils.lerp(camera[edge], fitCamera[edge], overviewFit);
      }
      camera.updateProjectionMatrix();
    }
  }

  function frame(now) {
    request = 0;
    if (!stage.clientWidth || !stage.clientHeight) return;
    syncViewport();
    layoutOrderStrip();
    sampleCamera(now);
    orient();
    livingLight.render(now, motion.matches);
    const riceId = primaryIds.get("rice_cooker");
    const showRice = riceId !== undefined && placements.get(riceId)?.zone === "kitchen" &&
      (selectedChange === riceId || presentation.get(riceId)?.focused ||
        labels.get(riceId)?.hasAttribute("data-planned") || (!manualView && insetButtons.has(riceId)));
    const doorAngle = showRice ? -Math.PI * .59 : 0;
    if (riceDoor.rotation.y !== doorAngle) {
      riceDoor.rotation.y = doorAngle;
      renderer.shadowMap.needsUpdate = true;
    }
    const applianceMoving = activeMotion.map(cue => cue.draw(now)).some(Boolean);
    if (washerRunning) drum.rotation.z = motion.matches ? 0 : (now - washerSince) * .004;
    if (jobRunning) {
      // The frame timestamp can be earlier than the time the reading was applied.
      const elapsed = Math.max(0, now - cleanSince);
      const progress = motion.matches ? .30 : (elapsed % 6800) / 3400;
      const distance = 1 - Math.abs(1 - progress);
      routeCurve.getPoint(distance, cleanPosition);
      cleaner.position.set(cleanPosition.x, .064, cleanPosition.z);
      cleaningTrail.forEach((dot, index) => { dot.visible = index / 22 <= distance; });
      renderer.shadowMap.needsUpdate = true;
    }
    const deliveryMoving = deliveryStartedAt !== undefined;
    if (deliveryMoving) {
      const progress = motion.matches ? 1 : (now - deliveryStartedAt) / DELIVERY_MS;
      drawDelivery(progress);
      if (progress >= 1) deliveryStartedAt = undefined;
    }
    if (departureStartedAt !== undefined) {
      const progress = motion.matches ? 1 : (now - departureStartedAt) / GUEST_WALK_MS;
      const open = cameraEase((progress - .25) / .18);
      const close = cameraEase((progress - .92) / .08);
      entranceDoor.rotation.y = Math.PI * .48 * open * (close - 1);
      if (progress >= 1) departureStartedAt = undefined;
    }
    const peopleMoving = people.draw(now, motion.matches);
    const sceneMoving = activeScene?.draw(Math.max(0, now - sceneStartedAt) / 1000, motion.matches);
    if (peopleMoving) renderer.shadowMap.needsUpdate = true;
    floorRings.visible = true;
    const ringGlowing = drawInsetMarks(now);
    renderer.render(scene, camera);
    floorRings.visible = false;
    const track = nowPlaying(primaryIds.get("speaker"));
    drawInsets(track);
    drawSpeakerTag(!timelineInsets || (!track?.resolved && !insetButtons.has(primaryIds.get("speaker"))) ? track : undefined);
    if (!timelineInsets && labels.size) placeLabels();
    if (changeButtons.size || selectedChange) placeChangeMarkers();
    const moving = transition || sceneMoving || deliveryMoving || peopleMoving || ringGlowing ||
      (!motion.matches && (now < readyAt || jobRunning || washerRunning || applianceMoving));
    if (!request && moving) request = requestAnimationFrame(frame);
  }

  for (const [id, values] of Object.entries(sampleReadings ?? {})) {
    setSampleReading(id, values);
  }
  updateRoomKey();
  motion.addEventListener?.("change", () => {
    paintTv();
    queue();
  });
  queue();
  new ResizeObserver(resize).observe(stage);
  return { resize, setPresentation, setMarkers, setInsetOrders, setDeliveryMoment, setCleaningMoment, setGuestDeparture, focus, selectRoom, closeSelection, showChangeMarkers, clearChangeMarkers, onMarker,
    setScene, clearScene, setSampleReading, setFridgeNoticeItems, setPersonActionClient, anchor: project };
}
