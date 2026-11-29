import { createHouse } from "../spira_simulator/ui/house/house.js";
import { Box3, Vector3 } from "../spira_simulator/ui/house/vendor/three.module.min.js";

export function projectedMeshes(model, camera) {
  const bounds = new Box3();
  const vertex = new Vector3();
  model.traverseVisible((mesh) => {
    if (!mesh.isMesh) return;
    const positions = mesh.geometry.attributes.position;
    for (let index = 0; index < positions.count; index++) {
      bounds.expandByPoint(vertex.fromBufferAttribute(positions, index).applyMatrix4(mesh.matrixWorld).project(camera));
    }
  });
  return bounds;
}

export function houseHarness(t, { width = 680, height = 450, reducedMotion = false,
  textWidth = text => text.length * 14, insetTextWidth, orderItemsPerRow = Infinity, ...options } = {}) {
  let now = 1, nextTimer = 0, frame, scene, camera;
  const canvases = [], images = [], renders = [], timers = new Map();
  const noop = () => {};
  const gradient = () => ({ stops: [], addColorStop(at, color) { this.stops.push([at, color]); } });
  const element = () => {
    const attributes = new Map();
    return {
      children: [],
      append(...children) { this.children.push(...children); for (const child of children) child.parent = this; },
      insertBefore(child, reference) {
        if (child.parent) child.remove();
        const index = reference === null ? this.children.length : this.children.indexOf(reference);
        this.children.splice(index, 0, child);
        child.parent = this;
      },
      replaceChildren(...children) { this.children = []; this.append(...children); },
      addEventListener(type, callback) { this[`on${type}`] = callback; },
      focus() { document.activeElement = this; },
      remove() { this.parent.children = this.parent.children.filter(child => child !== this); },
      setAttribute(key, value) { attributes.set(key, value); },
      getAttribute: key => attributes.get(key),
      hasAttribute: key => attributes.has(key),
      classList: { toggle: noop },
      style: { setProperty: noop },
      offsetWidth: 210,
      offsetHeight: 100,
      get clientWidth() {
        if (this.className === "house-inset-value") return parseFloat(this.parent.parent.style.width) - 18;
      },
      get clientHeight() {
        if (this.className === "house-order-strip") return 48;
      },
      get scrollWidth() {
        if (this.className === "house-inset-value") return insetTextWidth?.(this.textContent);
      },
      get scrollHeight() {
        if (this.className === "house-order-strip") {
          return Math.ceil(this.children.length / orderItemsPerRow) * 24;
        }
      },
    };
  };
  const globals = {
    document: {
      addEventListener(type, listener) { this[`on${type}`] = listener; },
      removeEventListener(type) { delete this[`on${type}`]; },
      fonts: { load: () => new Promise(noop) },
      createElement(tag) {
        if (tag !== "canvas") return element();
        const calls = [], textDraws = [];
        const ctx = new Proxy({
          createRadialGradient: gradient, createLinearGradient: gradient, fillRect() { calls.push(["fill", this.fillStyle]); },
          drawImage(image) { calls.push(["image", image.src]); },
          fillText(text, x, y) {
            calls.push(["text", text]);
            textDraws.push({ text, x, y, font: this.font, align: this.textAlign, baseline: this.textBaseline });
          },
          stroke() { calls.push(["stroke"]); },
          measureText(text) { return { width: textWidth(text, this.font) }; },
        }, { get: (target, key) => target[key] ?? noop });
        const canvas = { calls, textDraws, getContext: () => ctx };
        canvases.push(canvas);
        return canvas;
      },
    },
    Image: class { set src(source) { this.source = source; images.push(this); } get src() { return this.source; } },
    ResizeObserver: class { observe() {} },
    matchMedia: () => ({ matches: reducedMotion }),
    devicePixelRatio: 1,
    requestAnimationFrame(callback) { frame = callback; return 1; },
    setTimeout(callback, delay) { timers.set(++nextTimer, { at: now + delay, callback }); return nextTimer; },
    clearTimeout(id) { timers.delete(id); },
    performance: { now: () => now },
  };
  for (const [key, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key]);
  }
  const rect = () => ({ left: 0, top: 0, width, height });
  const canvas = { ...element(), getBoundingClientRect: rect };
  const stage = { ...element(), ownerDocument: document, clientWidth: width, clientHeight: height, getBoundingClientRect: () => ({ ...rect(), width: stage.clientWidth, height: stage.clientHeight }) };
  let viewport, scissor, scissorTest = false;
  const house = createHouse(stage, {
    createRenderer: () => ({
      domElement: canvas, shadowMap: {}, capabilities: { getMaxAnisotropy: () => 1 }, getPixelRatio: () => 1,
      setPixelRatio: noop, setSize: noop, setClearColor: noop,
      setViewport(...rect) { viewport = rect; },
      setScissor(...rect) { scissor = rect; },
      setScissorTest(enabled) { scissorTest = enabled; },
      render(value, view) {
        value.updateMatrixWorld(true);
        scene = value;
        if (!scissorTest) camera = view;
        renders.push({ scene: value, camera: view, eye: view.position.toArray(), viewport,
          scissor: scissorTest ? scissor : null });
      },
    }),
    ...options,
  });
  house.focus(undefined, { instant: true });
  return {
    house, images, stage, renders, rendererCanvas: canvas,
    get scene() { return scene; },
    get camera() { return camera; },
    canvas: width => canvases.find(canvas => canvas.width === width).calls,
    load(image) {
      Object.assign(image, { naturalWidth: 720, naturalHeight: 400 });
      image.onload();
    },
    draw(at) {
      now = at;
      renders.length = 0;
      for (const [id, timer] of timers) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.callback();
      }
      const next = frame;
      frame = undefined;
      next?.(at);
    },
    markers(values, {
      guests, person, planned = false, dataset, controls, inventory, captions, namedChanges, signals = [], entrance = true,
    } = {}) {
      const nodes = Object.entries(values).map(([device, reading]) => ({
        ...element(), dataset: {
          device, values: JSON.stringify(reading), observedContent: captions?.[device], insetPerson: namedChanges?.[device],
          ...inventory?.[device], ...person?.[device], ...controls?.[device],
        },
        hasAttribute: name => planned && name === "data-planned",
        querySelector: selector => selector === ".home-device" && namedChanges?.[device] ? {
          dataset: { change: "person" },
          querySelector: () => ({ textContent: namedChanges[device] }),
        } : null,
        closest: () => null,
      }));
      house.setMarkers({
        dataset,
        querySelectorAll: () => nodes,
        querySelector: () => entrance || signals.length || guests ? {
          ...element(), dataset: { ...guests },
          querySelectorAll: () => signals.map(signal => ({ dataset: typeof signal === "string" ? { signal } : signal })),
          querySelector: () => ({ textContent: "현관 소식" }),
        } : null,
      });
    },
  };
}
