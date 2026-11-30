import { displayTime } from "./story-time.js";

const ROOMS = { "현관": "entrance", "거실": "living_room", "주방": "kitchen", "다용도실": "utility" };
const DELIVERY = "package.brought_in";
const TRIGGERS = { [DELIVERY]: "택배를 들여오면", guest_arrived: "손님이 오면", event_end: "행사가 끝나면" };
const TASK_LABELS = { run: "기기 동작", standby: "사용 준비", notice: "안내" };

export function savedPlanStage(trace, episodeId) {
  if (trace?.episode_id !== episodeId) return null;
  return trace?.stages.find(({ name, state }) => name === "s5" && state === "done")?.result ?? null;
}

export function planPreviewMoments(stage) {
  if (!stage) return [];
  const lines = new Map(stage.cards.flatMap(({ lines }) => lines.map(line => [line.task_id, line.text])));
  const tasks = stage.preview_plan?.tasks ?? [];
  const moments = tasks.map(({ task_id, actions, trigger, way }) => ({
    id: task_id, kind: "planned", title: lines.get(task_id) || TASK_LABELS[way] || "예정 작업",
    ready: true, focusDevices: [...new Set(actions.map(({ device }) => device))],
    at: trigger.time, event: trigger.event,
    story: displayTime(trigger.time) || TRIGGERS[trigger.event] || "조건이 충족되면",
  }));
  const schedule = ({ at, event }) => event === DELIVERY ? -Infinity : at ? Date.parse(at) : Infinity;
  moments.sort((a, b) => schedule(a) - schedule(b));
  return [{ id: "plan", kind: "plan", title: "집에서 계획 보기", ready: true, focusDevices: [] }, ...moments];
}

export function planPreviewMarkers(devices, deviceFromMarker) {
  const root = document.createElement("div");
  root.id = "viewer-markers";
  root.className = "viewer-markers";
  for (const { id, type, label, room } of devices) {
    const marker = document.createElement("div");
    marker.className = "viewer-marker";
    Object.assign(marker.dataset, {
      device: id, deviceType: type, deviceName: label ?? "", roomLabel: room ?? "",
      sceneZone: ROOMS[room] ?? "living_room", values: "{}", observation: "missing",
    });
    const card = document.createElement("article");
    card.className = "home-device";
    const name = document.createElement("h3");
    name.textContent = deviceFromMarker(marker.dataset).name;
    card.append(name);
    marker.append(card);
    root.append(marker);
  }
  return root;
}
