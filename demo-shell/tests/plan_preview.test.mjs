import test from "node:test";
import assert from "node:assert/strict";
import { planPreviewMoments, savedPlanStage } from "../ui/plan-preview.js";

test("saved S5 preview shows timed and event tasks, including tasks outside the card", () => {
  const cards = [{ lines: [{ task_id: "t_clean#1", text: "Clean living room" }] }];
  const stage = { cards, preview_plan: { tasks: [
    { task_id: "t_clean#1", way: "run", trigger: { time: "2026-11-30T13:00:00+09:00" },
      actions: [{ device: "cleaner_01" }, { device: "cleaner_01" }] },
    { task_id: "t_notice#2", way: "notice", trigger: { event: "package.brought_in" }, actions: [{ device: "fridge_01" }] },
  ] } };
  const trace = { episode_id: "ep_1", stages: [{ name: "s5", state: "done", result: stage }] };
  assert.equal(savedPlanStage(trace, "ep_2"), null);
  assert.equal(savedPlanStage({ ...trace, stages: [{ name: "s5", state: "pending" }] }, "ep_1"), null);
  const [overview, notice, clean] = planPreviewMoments(savedPlanStage(trace, "ep_1"));
  assert.equal(overview.kind, "plan");
  assert.equal(clean.title, "Clean living room");
  assert.match(clean.story, /13:00/);
  assert.deepEqual(clean.focusDevices, ["cleaner_01"]);
  assert.equal(notice.story, "택배를 들여오면");
  assert.deepEqual(notice.focusDevices, ["fridge_01"]);
  assert.equal(planPreviewMoments({ cards, preview_plan: null }).length, 1);
});
