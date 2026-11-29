const world = document.getElementById("viewer-world");
const operatorObservations = document.getElementById("operator-observations");
const liveRegions = new Map(Array.from(document.querySelectorAll("[data-live]"),
  (node) => [node.id, node.outerHTML]));
let house;
const spotifyButton = document.getElementById("spotify-connect");
if (spotifyButton) {
  import("/sim/spotify.js").then(({ connectSpotify }) => connectSpotify(spotifyButton));
}
function selectRoomFromLink() {
  const room = document.getElementById(location.hash.slice(1));
  house?.selectRoom(room?.dataset.sceneZone);
}

function renderHouse() {
  if (!house) return;
  const markers = document.getElementById("viewer-markers");
  house.setMarkers(markers, { placeDevices: false });
}

async function openHouse() {
  const view = document.getElementById("viewer-house");
  try {
    const { createHouse, personActionClient } =
      await import("/sim/assets/house/house.js");
    house = createHouse(world, { viewer: true });
    house.setPersonActionClient(personActionClient("/operator/person", async () => {
      const response = await fetch("/sim/snapshot", { signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error(response.status);
      return response.json();
    }));
    renderHouse();
    selectRoomFromLink();
    view.classList.add("ready");
  } catch (error) {
    view.hidden = true;
    document.getElementById("world-unavailable").hidden = false;
    console.error(error);
  }
}

// Keep the canvas and the appliance controls mounted while refreshing observations.
async function refresh() {
  const warning = document.getElementById("connection-lost");
  const url = new URL(window.location.href);
  if (world || operatorObservations) url.searchParams.set("fragment", "true");
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(response.status);
    const update = new DOMParser().parseFromString(await response.text(), "text/html");
    for (const [id, previous] of liveRegions) {
      const next = update.getElementById(id);
      if (!next) throw new Error("Missing observations");
      if (next.outerHTML === previous) continue;
      liveRegions.set(id, next.outerHTML);
      const current = document.getElementById(id);
      if (id === "viewer-markers" || id === "operator-observations") {
        const { replaceHouseMarkers } = await import("/sim/assets/house/marker-refresh.js");
        replaceHouseMarkers(current, next);
        if (id === "viewer-markers") renderHouse();
      } else {
        current.replaceWith(next);
      }
    }
    document.body.classList.remove("disconnected");
    warning.hidden = true;
  } catch {
    document.body.classList.add("disconnected");
    warning.hidden = false;
  } finally {
    window.setTimeout(refresh, 1000);
  }
}

if (world) openHouse();
if (world) window.addEventListener("hashchange", selectRoomFromLink);
window.setTimeout(refresh, 1000);
