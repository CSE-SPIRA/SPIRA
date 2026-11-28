import assert from "node:assert/strict";
import test from "node:test";
import { cameraEase, compareObservations, createCameraQueue, groupShots } from "../spira_simulator/ui/house/camera.js";
import { houseHarness } from "./house-fixture.mjs";

const light = { id: "light_01", room: "living_room" };
const cleaner = { id: "cleaner_01", room: "living_room" };
const washer = { id: "washer_01", room: "utility" };
const entrance = { id: "entrance", room: "entrance", entrance: true };

test("only changed current World values, job transitions, and new entrance facts produce shots", () => {
  let state;
  function observe(revision, devices, events = [], epoch = "world") {
    const result = compareObservations(state, { revision, devices, entrance: events, epoch });
    state = result.state;
    return result.changes;
  }
  const reading = (device, values, current = true) => ({ ...device, values, current });
  const idle = reading(cleaner, { job_status: "idle" });
  const running = reading(cleaner, { job_status: "running" });
  const color = reading(light, { color: { hue: 50, saturation: 90 } });
  assert.deepEqual(observe(1, [color, idle], ["package"]), []);
  assert.deepEqual(observe(2, [reading(light, { color: { saturation: 90, hue: 50 } }), idle], ["package"]), []);
  assert.deepEqual(observe(3, [reading(light, {}, false), running], ["door", "package"]), [entrance, cleaner]);
  assert.deepEqual(observe(2, [color, idle]), []);
  assert.deepEqual(observe(4, [color, { ...running, jobId: "job_restart" }], ["door", "package"]), [cleaner]);
  assert.deepEqual(observe(5, [color, reading(cleaner, { job_status: "stopped" })], ["door", "package"]), [cleaner]);
  assert.deepEqual(observe(0, [color, idle], [], "new-world"), []);
});

test("a single changed device gets its own shot and simultaneous changes visit their rooms once", () => {
  assert.equal(groupShots([light])[0].device, light.id);
  assert.deepEqual(groupShots([light, cleaner]), [{ room: "living_room", entries: [light, cleaner], device: undefined }]);
  assert.deepEqual(groupShots([entrance, cleaner, washer, light]).map(({ room, device }) => [room, device]),
    [["entrance", undefined], ["living_room", undefined], ["utility", undefined]]);
});

test("the queue moves, holds each room, returns, then keeps the latest pending observation per device", () => {
  const queue = createCameraQueue();
  queue.enqueue([cleaner, washer]);
  assert.deepEqual(queue.tick(0), { shot: groupShots([cleaner, washer])[0], duration: 400 });
  assert.equal(queue.tick(200), undefined);
  queue.enqueue([light, cleaner]);
  queue.enqueue([light]);
  assert.equal(queue.tick(400), undefined);
  assert.equal(queue.tick(1599), undefined);
  assert.equal(queue.tick(1600).shot.room, "utility");
  assert.equal(queue.tick(2000), undefined);
  assert.deepEqual(queue.tick(3200), { shot: null, duration: 400 });
  assert.equal(queue.tick(3599), undefined);
  assert.equal(queue.tick(3600).shot.device, cleaner.id);
  assert.equal(queue.tick(4000), undefined);
  assert.equal(queue.tick(5200).shot, null);
  assert.equal(queue.tick(5600).shot.device, light.id);
  assert.deepEqual([0, .25, .5, .75, 1].map(cameraEase), [0, .15625, .5, .84375, 1]);
});

test("a change replaces an older visit that has yet to start in the active sequence", () => {
  const queue = createCameraQueue();
  queue.enqueue([cleaner, washer]);
  assert.equal(queue.tick(0, { reduced: true }).shot.room, cleaner.room);
  queue.enqueue([washer]);
  assert.equal(queue.tick(1200, { reduced: true }).shot, null);
  assert.equal(queue.tick(1216, { reduced: true }).shot.device, washer.id);
});

test("selection holds the queue and reduced motion cuts with the same hold", () => {
  const queue = createCameraQueue();
  queue.enqueue([entrance, washer]);
  assert.equal(queue.tick(0, { reduced: true }).duration, 0);
  queue.interrupt();
  queue.enqueue([washer]);
  assert.equal(queue.tick(1000, { blocked: true }), undefined);
  assert.equal(queue.tick(2000, { reduced: true }).shot.room, "entrance");
  assert.equal(queue.tick(3199, { reduced: true }), undefined);
  assert.deepEqual(queue.tick(3200, { reduced: true }), { shot: null, duration: 0 });
  assert.equal(queue.tick(3216, { reduced: true }).shot.device, washer.id);
});

for (const reducedMotion of [false, true]) {
  test(`the renderer holds a person's selection and then shows fresh World changes (reduced motion: ${reducedMotion})`, (t) => {
    const view = houseHarness(t, { reducedMotion });
    const detail = view.stage.children.find(node => node.className === "house-change-detail");
    const marker = () => view.stage.children.find(node => node.className === "house-change-markers").children[0];
    const panel = () => view.stage.children.find(node => node.className === "house-person-panel");
    const overview = [8.5, 10.6, 17.4];
    view.house.setPersonActionClient(async () => {});
    function observe(revision, power, signals = []) {
      view.markers({ light_01: { power } }, {
        signals, dataset: { worldEpoch: "world", worldRevision: String(revision), personNames: '["엄마"]' },
        controls: { light_01: { personTarget: "mqtt:light_01", personActions: "[]" } },
      });
    }
    observe(1, true);
    view.draw(100);
    marker().onclick();
    assert.equal(panel().hidden, false);
    observe(2, false, ["package"]);
    view.draw(500);
    const selected = view.camera.position.toArray();
    view.draw(1500);
    assert.deepEqual(view.camera.position.toArray(), selected);
    assert.equal(view.stage.getAttribute("data-automatic-closeup"), "false");

    document.onkeydown({ key: "Escape", preventDefault() {} });
    assert.equal(panel().hidden, true);
    view.draw(1900);
    assert.equal(detail.textContent, "현관 소식");
    assert.equal(view.stage.getAttribute("data-automatic-closeup"), "true");
    if (!reducedMotion) {
      assert.deepEqual(view.camera.position.toArray(), overview);
      view.draw(2100);
      assert.notDeepEqual(view.camera.position.toArray(), selected);
    }
    view.draw(2300);
    const entranceShot = view.camera.position.toArray();
    assert.notDeepEqual(entranceShot, overview);
    view.draw(2500);
    assert.deepEqual(view.camera.position.toArray(), entranceShot);
    view.draw(reducedMotion ? 3100 : 3500);
    assert.match(detail.textContent, /거실/);
    view.draw(3900);
    view.draw(5100);
    view.draw(5500);
    assert.equal(detail.hidden, true);
    assert.deepEqual(view.camera.position.toArray(), overview);
    assert.equal(marker().getAttribute("data-changed"), "true");
  });
}
