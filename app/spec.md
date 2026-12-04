# App product specification

Status: ACTIVE. This document owns App behavior and acceptance. Shared HTTP
bodies, enum values, identifiers, and time rules remain under
[contracts](../contracts/README.md). The App MUST use generated contract models.

The [screen reference](screens.md) describes each screen, its states, words,
data and controls.

## 1. Purpose and boundaries

**P-R1.** The App MUST center on one preparation's lifecycle, from an order
capture through execution, intervention, and memory. Main (`준비`), Our Home
(`우리 집`) and Calendar (`캘린더`) MUST be the three tabs after first-run
onboarding, in that order, and the selected tab MUST be visibly marked. No plan approval is
required. (PC-1, PC-3, PC-5, PC-6)

**P-R2.** The App MUST use the Server for household, order, preparation, and
memory data. It MUST make zero requests to the Hub or Simulator. Google
Calendar is read on the phone. A command receipt MUST NOT be shown as a
confirmed effect. (PC-4, PC-5)

**P-R3.** The App MUST support both the real Server and the contract fixture Server at
`hub/tests/fixture_server`. Developer builds (`SPIRA_DEV_TOOLS=1`) running
against that fixture MUST be visibly labeled. (PC-4)

## 2. Requirements

### A1. Main lifecycle

Main MUST keep the order above the preparation area. Both areas remain in
place as Server state changes. Up to two cards for the same order can appear
together. Only Server-issued cards can appear. The presentation shell MUST
embed the App's actual web build when it shows the App.

| ID | Required presentation | Contract source |
| --- | --- | --- |
| M1 | The App MUST accept one to three ordered images from Android share or the gallery. Each selection MUST have one stable `source_id` for retry. After acceptance, show `받았어요` and the first available photo. Multiple photos have a position count and thumbnail selector. | `POST /v1/orders`, `received` |
| M2 | While the Server processes the order, show the waiting line, a progress bar, and a large local photo when available. The bar fills by stage from what the App sees (received 15 %, items read 40 %, intent found 70 %, card 100 %), creeping toward the next stage between results without reaching it, and only steps with reduced motion. It shows no percentage or stage name. The large photo keeps its own shape (at most 420 px tall), with thumbnails right below for two or three. Show the Server intent below the photo when supplied. | Episode and rationale detail |
| M3 | The order area MUST show names and quantities, plus only a count for masked items. Read failure MUST prompt the user to send again. | Episode `items`, `item_count`, `masked_count`, `read_failed` |
| M4a | The order MUST remain visible with a no-preparation message when the Server judges the order and supplies no cards. In the full order, show each item task once, in the order its item type first appears. Label the item type and guidance kind, and show the Server text and state. Scheduled guidance MUST say when it will appear and completed guidance MUST say where it was shown. | Episode `judged`, empty `card_ids`, `item_tasks[].item`, `kind`, `text`, `state` |
| M4b | A held card MUST show the Server's text verbatim. | Episode `held`, card held template |
| M5 | With a card present, the order MUST default to one summary row with a thumbnail when available, item count, visible item names and remaining count, and a chevron. Tapping the summary MUST reveal or hide the full order. Tapping a screenshot thumbnail MUST open the available screenshots full screen. A preparation card MUST name the calendar event it prepares for in one small line, matched through the rationale's `calendar_event_id` for the card and titled from the phone's calendar (day and time only when the phone lacks the event; no line without an event). It MUST show the Server's text verbatim as its large lead from the plan until the end, then its timed or triggered lines and applicable controls. The card stays fixed while lines run: it shows no time lead, no progress count or bar and no house plan (those belong to the presenter page and Our Home). The App MUST deduplicate local notifications by `card_id` and `updated_at`, and honor `notify` for new and newly timed cards. | Card poll `text`, `starts_at`, `lines`, `summary`, `notify` |
| M6 | The App MUST show each supplied line state distinctly, including the Server's note. The lines of the house's latest step (latest scheduled time, else first execution, among started lines) MUST carry the now colour, so it moves step by step even when a command finishes at once; an earlier line still running keeps its state text only. An awaited event shows as the line's trigger timing (for example `손님이 오면`). | Card poll `lines[].state`, `note`, `lines[].when` |
| M7a | Line off MUST remain available while a line runs. Line on MUST be available only before start. A 409 indicating start MUST remove that control. Stop applies only to its card. Accepted requests MUST remain pending until refreshed card state confirms the change. A reaction 404 MUST show one message, `아직 이 서버에서는 끌 수 없어요`, and restore the control without retrying. | Card `line_off`, `line_on`, `stop` reactions |
| M7b | A human change MUST show the changed state and Server note. A person-started standby task uses the Server's resulting state. | Card `user_changed`, `note`, `done` |
| M8 | The App MUST show the supplied restoration outcome and note per line. | Card `lines[].end_state`, `note` |
| M9 | When the observation window closes, the card MUST become a memory sheet that fits one phone screen: the event and day, the verdict, the intent, one row per line with a single result (the person's reaction when there was one, else the line state; details on tap), and the order as one line with its screenshot when the phone kept it. The Server keeps no screenshots; the phone keeps a small copy for its recent orders. | Episode rationale `intents[].intent_text`, `tasks`, `observations` |
| M10 | At episode close, live cards MUST leave Main and the latest memory sheet MUST stay until the next accepted order or acknowledgment. Calendar MUST keep the closed episode marker regardless of acknowledgment. | Episode `closed`, last card update, episode history |

The App MUST use the card poll's `server_time` cursor, reconcile cached cards
with the Server after startup or reconnect, and avoid inventing a planned
end condition. Poll every 30 seconds, with a three-second foreground cadence
during active preparation or intake. Show the last known state and a connection
notice while reads fail.

Main shows no house plan; Our Home lights the devices targeted by running
lines.

The App MUST poll the shared episode and its rationale during intake. A rationale
404 before S2 is expected. The bar indicates that analysis is running.
The collapsed order summary and preparation card replace the progress block
when the card arrives.

If the household episode list returns 404, 405, or 501, card refresh MUST
continue using episode detail for the open cards, the newly shared order, and
previously seen episodes. The App MUST defer retrying the list until a later
poll interval. Calendar MUST retain markers for episodes observed closing.

Memory MUST render `match`, `stopped`, and `unconfirmed` distinctly, and
`off`, `changed`, and `kept` as per-line results. If no observation is
available, show that the verdict is pending. The App MUST exclude evidence,
KB comparisons, unusual items, unbundled items, and explanatory prose.

### A2. Calendar

Calendar MUST show a month grid with month navigation and a today marker.
Each day MUST show up to two events as small title labels cut to the cell
(title and time in the tooltip), `+N` and an accessible count for more, and
each memory of this home as a small now-colour bookmark beside the date, apart
from the events.
Selecting a day MUST list its events with full titles and its memories.
Selecting a memory MUST open the sheet below the agenda, with purchased items,
masked count, and the card start when available. Main's memory sheet includes
line timing, restoration outcomes and notes when received in a card. Calendar
re-reads the line states and feedback from the rationale.

On phones without a Google client, Calendar MUST show `예시 일정` in muted type
below the month row while fixture or preview samples are shown. Where the phone
can read Google Calendar, Calendar MUST show only the full-width
`Google 계정으로 계속` button with a single-line label when disconnected. When
connected, Calendar MUST show `Google 캘린더 연결됨` and `Google 연결 해제` on
the same row.

The connect button in Calendar and Setup MUST use the Neutral theme from [Google's branding guidelines](https://developers.google.com/identity/branding-guidelines).

The App MUST read the next 14 days from the connected account's primary Google
calendar using read-only access. Calendar MUST offer `일정 추가` on the selected
day and let the user edit or delete any event while connected. The App MUST
keep additions, replacements by Google event ID and deletions on the phone
across calendar reads and restarts. Additions MUST use IDs that cannot collide
with Google event IDs. Calendar and cards MUST use the merged list.

The App MUST send the merged events within the next 14 days with
`PUT …/calendar`. At most once per 30 seconds of Server time, it MUST read
`GET …/calendar` and resend the merged list if the stored IDs or times differ.
Disconnecting MUST clear the edits and restore the disconnected calendar.
Connecting again MUST open the Google account chooser. Fixture and preview use
the bundled replay dates when disconnected and send them with `PUT …/calendar`.

With `SPIRA_PEER=server` and Google disconnected, the App MUST own the
household's calendar and keep its titles on the phone. It MUST start from the
demo home's events (`server/dev/home.demo.yaml`, bundled in
`assets/demo-home-plan.json`), resolving `+Nd HH:MM` in Seoul from the first
cards response's `server_time` as the Server's seed does, and persist the list.
Calendar MUST offer `일정 추가` on the selected day and open an event to edit or
delete it, with a title, a date, a start and an end only. After each change the
App MUST send the events that have not ended and start within 14 days of
Server time with `PUT …/calendar`. Later events stay on the phone until they
come within 14 days. At most once per 30 seconds of Server time, the App MUST
read `GET …/calendar` and send the same list again when the stored ids or
times differ, for example after a demo reset. A Server without that route
gets the list only when it changes. Calendar's today follows Server time.

With `SPIRA_PEER=server`, the App MUST read `GET …/profile` at most once per 30
seconds of Server time and show the stored household types. It MUST send types
only when the user saves them.

Calendar MUST use the household episode listing when available and known
closed episodes otherwise. It MUST date a
closed episode in the household time zone using the last observed card
`starts_at`, with `shared_at` as the fallback for a card the App never saw.
A card seen only in the held state has no marker. The App MUST reconstruct the
sheet from episode detail and rationale without cached card bodies.

### A3. Our Home and onboarding

Our Home MUST show the whole fixed demo house plan and the chosen household
types on one page. The types appear read-only with `수정`, which opens the full
form with `저장` (`PUT …/profile`) and `취소`. Group its
devices by room in the plan only and label the inventory `예시 집`. Tapping a
device MUST leave it out of SPIRA, or bring it back, with
`PUT …/exclusions` (APP-17), and show the excluded mark on its icon with no
text once the Server returns the stored list. Later orders plan no task on an
excluded device; tasks already planned keep running. With `SPIRA_PEER=server`
the App MUST read `GET …/exclusions` with the household types, so a demo reset
clears the marks. A Server without the route shows `아직 이 서버에서는 바꿀 수
없어요` and keeps the plan unchanged.

Our Home MUST match the latest-step lines of open cards (the lines in the now colour on Main) to devices through
`GET /v1/episodes/{id}/rationale`, using the task's card and task identifiers
and its `devices` identifiers, types, and rooms, and light those devices and
their rooms on the plan as the Main card does. Our Home has no line rows or
line controls.
Onboarding MUST show the fixed example device list read-only. `SPIRA_HOUSEHOLD_ID` MUST
open an existing household directly, including one created by the Server's demo
home script. `SPIRA_FIRST_RUN=1` MUST start at Welcome with no household,
even when a household is configured or setup was previously completed. Opening
a household MUST require only the Server connection.

| ID | Requirement |
| --- | --- |
| ON-1 | First-run Setup MUST open with the larger SPIRA mark, `온라인 주문을 보고, 그날에 맞춰 집을 미리 준비해요.` and `시작하기`. The next four steps MUST show progress from `1 / 4` (Google) through `가구 유형`, the connection code and `집 기기 확인` (`4 / 4`). |
| ON-1a | With a Google client, step 1 MUST show `Google 계정으로 시작`, `앞으로 14일의 일정을 참고해 준비할게요.`, `Google 계정으로 계속` and `건너뛰기`. Without a client, step 1 MUST offer only `건너뛰기`. Canceling MUST leave the Google step visible with no error. Other sign-in or authorization failures MUST show `Google에 연결하지 못했어요. 건너뛰고 나중에 캘린더에서 연결할 수 있어요.` Calendar read and sync failures MUST use calendar messages. Setup save failures MUST use the setup save message. Connected events MUST sync to `PUT …/calendar` after the household exists. |
| ON-2 | The user MUST be able to select multiple household types. Chips MUST keep their size. Setup and Our Home use F2 selection styling. During Setup, a blocked combination from the household type contract MUST disable `우리 집 만들기` and show a reason above it. Rare combinations MUST remain selectable with no message. A 422 `household_types_invalid` response MUST show the Server's Korean reason inline when available, with a generic Korean fallback. (APP-12) |
| ON-3 | Household creation MUST display the returned `hub_api_key` as a copyable connection code, with instructions for entering it on the Hub. |
| ON-4, ON-5 | The device step MUST show the grouped fixed demo home inventory with its delegation exceptions and a delegation hint while the delegation route is unavailable. |
| ON-6 | Save MUST stay disabled while the inventory is loading or unavailable. A successful save MUST complete onboarding and open Main. A save error MUST leave the review open. |

### A4. The three ways to turn something off

Future non-delegation is a per-device setting and requires the Server routes
described above. App intervention sends card-scoped line off/on or stop from Main. A press MUST show its pending state
immediately and let the Server confirm the effect. A change made at home is reported through the Server and shown
with the resulting state and note. Switching off all lines does not count as
Stop. The App MUST provide no Stop All control.

### A5. Presentation

Main, Calendar, Our Home, Setup, connection notices, and the photo and memory
sheets MUST use F2 tokens and Noto Sans KR. Card timing stays on the left and
state on the right. F2 controls MUST have hit areas of at least 44 × 44 logical
pixels. Each screen MUST distinguish one primary action when available.
Developer builds connected to the fixture MUST use a small qualifier on
the numbered Setup steps and after Setup.
User-facing copy MUST use concise, natural Korean and omit internal diagnostics.

### A6. Removed surfaces

The App MUST omit WHY, order stories and evidence, order name or quantity
editing, household pause, settings memory and memory deletion, execution plans
on Calendar, automatic key handoff, and presenter controls.

### A7. Focus and deferred surfaces (12-01)

Until further notice, work targets the `h_demo` App: the presenter page's phone
and the real demo phone, both on the demo home (`SPIRA_HOUSEHOLD_ID=h_demo`,
`SPIRA_PEER=server`). Main, Calendar and Our Home are refined; their state MUST
follow the Server so the phone and the presenter page agree. Android share
and gallery selection stay. The following keep their current behavior and
tests but are not refined now: onboarding (A3 ON-1 to ON-6, AP-AT-1, AP-AT-19
first run, AP-AT-20, AP-AT-21), local notifications, Google Calendar
connection, the token dialog and connection notices, offline share queueing,
and the fixture browser preview.

## 3. Acceptance catalogue

All exits are observed through rendered UI and Server requests. A request to
the Hub or Simulator fails acceptance.

| ID | Scenario and observable exit |
| --- | --- |
| AP-AT-1 | Start a fixture preview with the first-run switch. See the Welcome mark and sentence, tap `시작하기`, and verify progress from `1 / 4` to `4 / 4` as you skip Google, select two types, create the household, copy the connection code, and review the read-only sample devices. Save to Main. The Server stores the household and types. |
| AP-AT-2 | Share two images from Android and pick one from the gallery. Both go through M1, M2, and M3. |
| AP-AT-3 | Send an order requiring no preparation. The order remains at M4a with an empty preparation area. |
| AP-AT-4 | Send an order requiring preparation. An M5 card appears with no evidence, comparisons, or examples. |
| AP-AT-5 | Turn off a running line, turn another line off and on before it starts, then stop the card. Each request remains pending until confirmed. Started lines offer no on control. |
| AP-AT-6 | A person changes a light at home. The next poll shows the human-change state and Server note. |
| AP-AT-7 | Close the observation window, then the episode. The card becomes M9, stays on Main after close, and leaves a dot on its start day. Acknowledge it or accept another order. The sheet leaves Main and the dot remains. |
| AP-AT-8 | Select the day with a memory dot and tap its memory. The M9 sheet opens without explanatory prose. |
| AP-AT-9 | Open Our Home. The whole fixed demo plan appears with no device list below it. With a running line, its target devices and rooms are lit. Tap a device: the Server stores it in `exclusions` and its excluded mark appears; tap again to clear it. The next order plans nothing on an excluded device. The household types show read-only until `수정`. |
| AP-AT-10 | Open Calendar. Navigate months and return to today. Find the birthday label and memory dot on their dates, and select a date to see its agenda. |
| AP-AT-11 | Start a fixture or preview without Google. Calendar shows `예시 일정` and the Server receives the same events. Connect Google from Calendar and verify that its read replaces the samples. |
| AP-AT-12 | With no card, see the full order. When the card arrives, see one summary row above its title. Expand and collapse the order and verify guidance appears only in the full list. |
| AP-AT-13 | Inspect Main and setup at phone width. The shared typeface and tokens are applied, line timing and state are legible, and the fixture qualifier is secondary in a developer build. |
| AP-AT-14 | Return 404, 405, or 501 for the episode list. The shared order advances to its card, existing cards remain usable, and observed closures leave Calendar dots. The list is retried after a backoff. |
| AP-AT-15 | Return 404 to line off, line on, or stop. The card shows one calm message and its control is restored without resending the request. |
| AP-AT-16 | Hold each processing stage until its data is stored. The bar steps to 15 %, 40 % and 70 % as receipt, items and Server intent are stored, never past the next stage before its data, then the collapsed order and card replace it. Only the supplied intent appears below the photo. With reduced motion the bar only steps. |
| AP-AT-17 | Supply multiple items of one type and one guidance task. The expanded order shows one guidance entry for that task, with item type, kind, Server text, and state wording. |
| AP-AT-18 | Open a real Server household without Google. Calendar shows the demo home's events on Server time and the Server receives those within 14 days. Reopen and nothing is sent again. Add, edit and delete an event; each change reaches the Server and survives a restart. Make the Server hold other ids or times and the list is sent again within 30 seconds of Server time. With Google connected the App's own events are not sent. A Server household type change appears in Our Home without a write. |
| AP-AT-19 | Open the household configured by `SPIRA_HOUSEHOLD_ID` using only the Server URL and App credentials. Main opens directly. With `SPIRA_FIRST_RUN=1`, Setup opens at Welcome. |
| AP-AT-20 | At phone width with 170% text, select `3~4인` and verify the other chips stay in place. Select `맞벌이` without `부부·커플` and verify the reason appears above the disabled `우리 집 만들기`. Add `부부·커플` and verify the reason clears and creation becomes available. |
| AP-AT-21 | On the Google step, cancel sign-in and verify the step stays open without an error. Trigger an authorization failure, a calendar read failure, and a local save failure and verify their distinct messages. |
