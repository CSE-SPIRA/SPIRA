# Simulator

Owner: Yejoon Kim

The Simulator runs one household per process, with its own SQLite state and an MQTT device interface. It provides an open-space 3D viewer with person actions and a private operator for household occurrences, device actions, faults, and C-3 comparisons. [Specification](spec.md) · [Device protocol](protocol.md)
[Screen reference](screens.md)

## Run locally

From `simulator/`, use Python 3.12 or newer. Substitute your Python executable if it has a different name.

```bash
python3.12 -m venv .venv
.venv/bin/pip install -e ../contracts/generated/python -e '.[dev]' -r ../demo-shell/design/requirements.txt \
  -r ../hub/requirements.txt
```

Set `WORLD_OPERATOR_TOKEN` in your local environment to enable the operator. Its HTTP Basic username is `operator` and its password is the configured token. A viewer-only run can omit both operator settings. The process commands use loopback defaults.

| Process | Command |
| --- | --- |
| MQTT broker | `/opt/homebrew/sbin/mosquitto -p 1883` |
| Simulator, `h_042` | `WORLD_DB=/private/tmp/spira-h_042.db WORLD_OPERATOR=1 WORLD_PLANS=../contracts/fixtures/ep_9031/plan.v3.json .venv/bin/uvicorn spira_simulator.api:app --host 127.0.0.1 --port 8730` |
| Simulator, `h_051` | `WORLD_PROFILE=spira_simulator/profiles/ep_9120.json WORLD_DB=/private/tmp/spira-h_051.db MQTT_PREFIX=spira/h_051 WORLD_OPERATOR=1 WORLD_PLANS=../contracts/fixtures/ep_9120/plan.v2.json .venv/bin/uvicorn spira_simulator.api:app --host 127.0.0.1 --port 8731` |

Open `/sim/viewer` on the household's port for the Korean test home. The 3D household shows the profile's floor zones, observed device values, entrance events, and the Seoul wall clock. Shared house modules, design tokens, and IBM Plex Sans KR fonts are available at `/sim/assets/house/`. Set `WORLD_PEER_VIEWERS` to show links to the other homes. In the local environment for `h_042`, set it to `부모님 댁=http://127.0.0.1:8731/sim/viewer`. On `h_051`, point a `지아네` link to port 8730. Separate multiple label and URL pairs with commas. Use addresses reachable by the presenting device.

The viewer opens on a fitted overview. Fresh World changes open close-up
insets over the same scene. The latest value updates a device's inset in
place. Up to three insets stay visible until replaced. Select a device or
inset for a close-up, observed value, and available person actions. In the
birthday home, the person selector starts at **엄마** and remembers the last
choice. An action paints immediately while World confirms the reading. On
failure the house restores the last observed value and shows the failure.
Escape returns to the overview. The zone links frame a selected floor zone
and show its devices. The live room-by-room observations and restore log are
on `/operator`.

Open `/sim/library` for the active v0 look sample. It applies the birthday goods, garland, and balloons through the scene input, with separate sample readings and a sample guest arrival. The sample TV reading displays the children's party template. The shelf shows isolated slot samples. The preview starts with the sample living-room light off. **무드등 빛 퍼짐** turns the sample light pink and plays the floor effect. **조명 끄기** turns the sample light off again. The preview is local to the browser.
Select the light marker after either action to inspect the change.

### Scene input and people

`createHouse(...).setScene({ moment?, slots: [{ slot, params, anchor }], artwork?: { tv?, fridge_panel? } })` applies one browser-local scene. The [slot vocabulary](spira_simulator/ui/house/slots.json) supplies IDs, allowed parameters, defaults, and anchors. `validateScene(scene, vocabulary)` and `setScene(scene)` return `{ ok, reasons }`. Unknown fields or invalid values reject the whole scene and preserve the previous one. Image references accept PNG, JPEG, or SVG image data URLs and same-origin paths. The TV draws supplied artwork for the matching observed reading. The scene schema retains `fridge_panel` for recordings. The fridge shows a notice light and a short line on its door display, with
an icon when the notice names a food in the shared item vocabulary. The inset may shorten the notice and the device tile shows the full text.

`clearScene()` withdraws the props, effects, appearance overrides, and artwork. Scene motion runs once on decorative objects. Person slots change appearance only for people already present. The viewer and an embedded house get guest arrival and departure from World home events, and place a named person by the device for six seconds after an observed action. The standalone viewer draws TV templates from World readings with the same rules as the demo shell.

Open `/operator` for **집에서 일어나는 일** and backup device controls. Use **택배 들이기**, **손님 도착**, and **파티 끝** to act out the household events. Each control shows the latest observed event and its Seoul time. The profile can set the button names in `home_action_labels`.

The named panel buttons are under **Person actions**. The `demo_people` profile field supplies the names and roles. The generic controls below still take an optional display name and a **Device panel** or **Other app** path. Class A panel changes report a local operation under PQ-01. The truth journal records the name and path, and the operator snapshot keeps the latest operator action per device. These fields are available under `/operator/truth` and `/operator/snapshot`.

Use the named controls to turn off the cleaner during a run, change music on
the display, or change the light colour. Each updates World and is observable
by the Hub through the device interface.

Open `/app` for the phone-sized Korean appliance app. Use the operator login and select who is acting. It defaults to 아빠 on `h_042` and the first configured person on `h_051`. Appliance changes use `other_app` with `local_operation: false`. To run it on a second phone, bind Uvicorn to a reachable interface with `--host 0.0.0.0` and use the simulator host's LAN address and port on a trusted demo network.

Select the inventory at startup with `WORLD_PROFILE`. It defaults to [`h_042`](spira_simulator/profiles/ep_9031.json) with nine virtual devices. The [`h_051`](spira_simulator/profiles/ep_9120.json) profile has four virtual devices and the same home event controls. Give each process a separate `WORLD_DB`, MQTT prefix, and HTTP port when running both homes. Reopen the same database for that household to retain device state, offline state, receipts, witnesses, jobs, and truth. Command and readback fault arms are in memory. A physical entry is labelled physical and unqualified and stays unavailable until a driver is provided.

### TV wallpaper

Install the optional image client with `.venv/bin/pip install -e '.[wallpaper]'`.
Set `GOOGLE_APPLICATION_CREDENTIALS` to the service-account JSON path. The
file supplies the Vertex project. `SPIRA_TV_IMAGE_MODEL` defaults to
`gemini-3.1-flash-lite-image`. An empty model or missing credentials leaves
the templates active. The viewer and live demo shell show the generated slides once they are ready. With reduced motion it holds the first slide still.

Each World uses a media directory beside its SQLite file. For
`WORLD_DB=state/house.db`, images live in
`state/house.db.media/tv-artwork/<sha256>/`. The hash uses the exact
Server text. The media directory ignores its contents in Git.

### Spotify speaker

Set `SPOTIFY_CLIENT_ID` to a Spotify app's client ID. Register the redirect
URI for the Simulator's exact port, for example
`http://127.0.0.1:8730/sim/spotify/callback`, and open the standalone viewer
at `http://127.0.0.1:8730/sim/viewer`. Use a Spotify Premium account with
access to that app. The profile must expose `play_music`, `volume`, and
`off` on the speaker. The live demo profile includes them.

Click the Spotify icon and approve the popup. The initial click activates
audio in the SDK, which registers **SPIRA 스피커** in the viewer tab after
authorization. Later visits use the stored authorization and need one
click on the icon to activate audio in the new tab. Keep that tab open for
playback. The glyph is grey when idle and Spotify green when connected.
An error dot indicates that the tooltip has more information. The house
shows the current track as `track name · artist` with its album cover when
available. Without a current track report, it shows the search result's name
and cover or falls back to the World reading.

For `WORLD_DB=state/house.db`, the refresh token is stored in
`state/house.db.media/spotify-refresh-token` with permissions `0600`.
Spotify search results are cached by exact text for the process lifetime.
Use Uvicorn's `--no-access-log` option to keep callback query strings out of
the access log.

### Demo

Run `scripts/demo-up --no-shell` from the repository root to start the fixture
Server, MQTT broker, Hub, and Simulator together. The launcher prints the viewer,
operator, Hub dashboard, and fixture URLs. Follow the [live demo steps](../README.md#run-the-demo)
to start the replay. Press Ctrl-C to stop the stack.

The standalone house draws device displays from World observations. The
[demo shell](../demo-shell/README.md) can supply optional illustrations through
the scene input. It keeps the card visible on the left and returns the house
to the overview when the presenter advances.

With `WORLD_OPERATOR=1`, the viewer uses the existing operator login policy
for person actions. When starting the Simulator and demo shell separately,
set `WORLD_HOUSE_SHELL_ORIGIN` on the Simulator to the shell's exact browser
origin, such as `http://127.0.0.1:8733`. Set `DEMO_SIMULATOR_URL` on the shell
to the Simulator origin reachable by that browser. The live shell house can
then use the same named controls. The current `demo-up` launcher does not
forward this setting.

At guest arrival, the entrance inset appears on top of the fitted overview.
The TV and light receive insets as their World changes arrive. The most recent
entries remain visible through the end of the scene. Offline recordings can use
the same house module and observation fragments.

## Tests

From the repository root. The design asset check also needs `demo-shell/design/requirements.txt` in the same environment:

```bash
PYTHONPATH=simulator PYTHONDONTWRITEBYTECODE=1 simulator/.venv/bin/python -m pytest -rx simulator/tests
```

Tests use in-process protocol fakes, HTTP stubs for both evidence sources, and a fixture Server receipt captured from the live birthday scene. The Mosquitto test uses a separate local broker when available. Tests marked `provisional` include Class A evidence pending PQ-01.

| Acceptance | Simulator evidence |
| --- | --- |
| SIM-AT-01, 03, 04, 05, 06, 07, 08, 09, 10, 14 | Passing locally. |
| SIM-AT-02 | The actor matrix passes against a stub. The live Hub → fixture Server birthday scene matched resident light and oven actions against received C-3 events. Class A rows are provisional pending PQ-01. |
| SIM-AT-16 | Stage labels and Class B behavior pass with configured targets. Class A comparisons are provisional. Physical Tapo and native Matter interoperability need integration. |
| SIM-AT-18 | Simulator emits offset wall-clock observations. Full Server `DEMO_MODE=1` run needs integration. |
| SIM-AT-19 | Both profiles expose their device zones, values, entrance, wall clock, and configured links in HTTP tests. |
| SIM-AT-20 | HTTP tests check World change labels, guest windows and action-only overlays. Order details, intents, rationale, card text, Hub attribution and judge output stay out of the viewer. |
| SIM-AT-21 | HTTP tests submit the named panel and appliance-app forms and check the emitted signals and truth journal. The Class A panel signal is provisional pending PQ-01. |
| SM-AT-1, SM-AT-2, SM-AT-8–10 | Node tests cover the fixed overview, inset rendering and replacement, selection, Escape, and reduced motion with the shared renderer. |
| SM-AT-3 | The fixture receives `cleaner.stopped` with `by: user` and the interrupted run result is `unknown`. The older end-to-end assertion that expects `user_changed` remains an expected failure. |
| SM-AT-4 | The viewer and World snapshot assertions check that Server judgment stays private. |
| SM-AT-5–7, SIM-AT-24–25 | Node tests check zone placement, view fit, appliance models, motion and on-body displays. Python tests check the Hub bindings, World readbacks, local cycles and Korean captions. |
| SIM-AT-22, SIM-AT-23 | Node tests cover selection, the named action, immediate rendering, confirmation, rollback and Escape. The fixture integration checks that changing the light from pink to yellow in the house yields a Hub event with `by: user`. |

## Where to change what

The viewer uses the shared 3D module in [`spira_simulator/ui/house/`](spira_simulator/ui/house).
The household inventories live in
[`spira_simulator/profiles/`](spira_simulator/profiles).
The live demo builds its profile from the home inventory through
[`home_profile.py`](spira_simulator/home_profile.py).
The builder combines the base house's properties with the Hub's command
bindings and the inventory's value schemas. The viewer uses each profile
device's room to position it.

## Contract boundaries

### Peer inputs and binding

Set the Hub's MQTT endpoint and prefix to match the Simulator. `MQTT_HOST`, `MQTT_PORT`, and `MQTT_PREFIX` default to loopback, `1883`, and `spira/g0`. MQTT credentials, if configured, are separate from the operator credentials.

The [`h_042` protocol](protocol.md#11-default-h_042-profile) and [`h_051` protocol](protocol.md#12-h_051-profile) define the Hub command mappings and operator raw signals.

Read replies carry `operation_id: null` and `local_operation: false`. A stale read retains its cached observation time. Missing readback has empty values and revisions with `available: true`. Unavailable readback uses empty values and revisions with `available: false`. The viewer shows the MQTT connection and last observed gap. Device event delivery after a gap starts with new observations.

| Setting | Input |
| --- | --- |
| `WORLD_PLANS_URL` | Live Server `GET /v1/hub/plans?household=h_042` URL. This takes precedence over `WORLD_PLANS`. Set `WORLD_PLANS_TOKEN` to the household's Hub key, sent in `X-API-Key`. |
| `WORLD_PLANS` | Local path or GET URL returning a generated C-1 `Plan` or `PlanPull`. Existing URLs continue to accept `WORLD_PLANS_TOKEN`. |
| `WORLD_HUB_STATE_URL` | Hub dashboard `GET /state` URL for the same household. When set, it supplies both the judge's C-3 events and the viewer's execution overlay. |
| `WORLD_PEER_VIEWERS` | Optional comma-separated viewer links in `label=URL` form. |
| `WORLD_HOUSE_SHELL_ORIGIN` | Exact browser origin of a separately started live shell. Allows its named person-action requests under the existing operator login policy. |
| `WORLD_EXECUTIONS` | Local path or GET URL returning the fixture Server's `/_fixture/receipts` object with a C-4 `executions` array. A standalone C-4 array also works. `WORLD_EXECUTIONS_TOKEN` adds an optional Bearer header. |
| `WORLD_RECEIVED_URL` | Fixture Server `/_fixture/receipts` GET URL. The judge reads the received C-3 batches in `events`. A flat C-3 array also works. `WORLD_RECEIVED_TOKEN` adds an optional Bearer header. Compare the events under **Private evidence** on the operator page. |

Leave `WORLD_HUB_STATE_URL` unset to use fixture receipts for evidence. For a live demo, set it to the Hub dashboard's `/state` URL and set `WORLD_PLANS_URL` to the Server's plan-pull URL for the selected household. Use `household=h_051` with the family-gathering profile. Supply the Hub key via `WORLD_PLANS_TOKEN` in your local environment and start the Simulator with the same process command above. A configured input that fails reports an error without switching to fixture data.

The attribution judge labels its source as `fixture_receipts` or `hub_state`. In Hub mode, it compares only device events the Hub marks delivered. Pending device events appear under `not_delivered` with the Hub's delivery error when available. In the viewer, local run outcomes from Hub task stories clear the corresponding waiting entries. Restore reports retain their outcome and show **pending delivery** when the Hub has yet to confirm delivery.

The grocery fixture `../contracts/fixtures/ep_9150/plan.v1.json` shows two planned fridge actions and no household preparation. Planned actions show the device, action, and trigger or time. The fridge label shows notice text once World observes it. The birthday fixture keeps the protective actions in the plan after the cleaning line is switched off. The viewer shows withheld releases in the Hub restore reports. Its filled device labels come from World readback, and their latest-change labels come from World truth.

Under **Private evidence**, set a command marker before an episode, then select **Count Hub commands**. Enter both offset timestamps to count over an explicit interval instead. The API is `POST /operator/judge/marker` and `GET /operator/judge/commands`, optionally with `start` and `end` query parameters. The count includes the start time and excludes the end time. A marker uses journal order so it works even when a command shares its timestamp. It persists in `WORLD_DB`.

Counts cover the first valid command arrival for each operation ID, including rejected commands and accepted commands with no effect. A write to only `show_notice` goes in `notices`; every other command goes in `other_commands`. For groceries, check for zero other commands and look for the notices under `fridge_01`. The report lists `recording_since` because databases opened before this feature have no command-arrival history before that time. Command counts are available without a received C-3 source.

### Needs integration

- Connect the Hub device adapter using the default profile protocol. Verify guest-window waiting, package release, independent readback, conditional restore, and operator actions with the Hub running. Exercise both an observed protective end and a time fallback that withholds release.
- Run the birthday flow through all peers with the production Server implementation in `DEMO_MODE=1`.
- Qualify the physical Tapo handover and native Matter driver path separately. The mixed-stage test exercises metadata and virtual behavior.

### Open questions

- E6-R3 and protocol §10 still describe fixture Server receipts as the required judge evidence. Should the Hub dashboard projection count toward SIM-AT-02, or should acceptance continue to require a Server-side receipt?
- `/state` exposes the latest 100 event records and latest 100 restore reports with their delivery flags. Task stories expose run outcomes without C-4 run delivery status. Would future acceptance need run delivery evidence or older dashboard records?
- For reads of undiscovered targets, the Simulator returns an unavailable report with `substrate: null`. The protocol leaves the substrate for such reads unspecified.
- The judge vocabulary has no verdict for combinations such as a resident reported as `spira` or a SPIRA effect reported as `unknown`. The operator lists those as unresolved. A child or guest reported as `unknown` uses `person-reported-unknown`.
- PQ-01 is pending. The fixture timestamps are historical and are only used as plan inputs or test evidence. Live scheduling comes from Server timestamps and the Hub's wall clock.
- The entrance protocol reports a door opening. The viewer labels the observed opening with its time. A current closed-door indication needs a close observation.
- The oven profile exposes a person start and automatic completion. A stop button needs a supported oven stop operation.
- E5-R6 allows a latest-change display label from World truth, while E6-R1 keeps truth fields out of viewer projections. The viewer renders the label and keeps raw truth fields in the operator. A named appliance-app action is shown as a person change based on World truth.
- Whether a late end event releases an already-withheld protective effect remains open in the Hub spec (O-24). Physical Tapo qualification (O-07) and real Server interoperability (SP-14) also remain open.
