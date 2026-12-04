# App screens

**ACTIVE.** This is the screen reference for the Android App and its browser preview on this branch. [Specification](spec.md) owns requirements and acceptance; this file says what each screen shows, when, with which words, from which data, and what each control does. Shared bodies and enum values are in [contracts](../contracts/README.md). Korean strings are copied from the code; the source file is named with each group.

## Screen map

| Screen | How it opens | Purpose |
| --- | --- | --- |
| Start and connection | App launch | Configuration check, token entry, Server reachability. |
| Setup (first run) | No household stored, or `SPIRA_FIRST_RUN=1` | Welcome, Google calendar, household types and creation, Hub connection code, device check. |
| 준비 (Main) | Tab 1 (default) | One preparation's lifecycle from sharing, analysis, and card controls through memory. |
| 캘린더 | Tab 3 | Month of events and memories; a day's agenda; a memory sheet. |
| 우리 집 | Tab 2 | Devices by room, lit while a preparation uses them; household types. |
| Order photos | Thumbnail in the order summary | Full-screen view of the submitted screenshots. |
| Stop confirmation | 멈추기 on a card | Confirms stopping one card's preparation. |
| Memory sheet | Main after close, or a memory on Calendar | What happened and the Server's verdict. |

The three tabs use the F2 bar with the `SPIRA` wordmark at the left. The four
numbered Setup steps center the wordmark. Welcome uses the larger mark in the
body. Calendar's month and navigation row are in the body. [brand.dart](lib/features/brand.dart)

The App never calls the Hub or the Simulator.

### Developer build

`SPIRA_DEV_TOOLS=1` enables the toolbar key (`서버 접속 토큰 입력`) in **우리 집** or when the Server asks for a token. Fixture runs show `미리보기 · 계약 테스트 서버` in small type beside the wordmark on screens with the top bar. In the fixture browser preview, Main shows the qualifier at its foot alongside `예시 주문으로 공유` (`주문을 보내는 중…` while sending).

Polling: every 3 seconds while an order is being read or a card is open, every 30 seconds otherwise ([app_controller.dart](lib/app_controller.dart) `_activePollInterval`, `_idlePollInterval`). Nothing on screen advances on a timer of its own; every change follows stored Server data or a confirmed request.

## Start and connection

Source: [main.dart](lib/main.dart), [app_controller.dart](lib/app_controller.dart).

| Condition | What shows | Controls |
| --- | --- | --- |
| `SPIRA_BASE_URL` missing or invalid | Centered `서버 주소를 설정해 주세요.` | None. |
| Restoring stored state | `저장된 정보를 불러오는 중이에요` | None. |
| Server answers 401 | Primary button `서버 연결에 필요한 접속 토큰 입력` below the top bar in the default build. Dialog title `서버 접속 토큰` with field `접속 토큰`. | `취소`, `연결`. Saving failure: `접속 정보를 저장하지 못했어요.` |
| Server unreachable | Banner `서버에 연결할 수 없어요`, after a first success `서버에 연결할 수 없어요. 마지막 확인 {HH:MM}`. The last view stays readable. | Pull to refresh. |
| Stored state unreadable | `저장된 정보를 불러오지 못했어요.` | Retry by restarting. |
| Refresh failed for another reason | `새로 불러오지 못했어요. 다시 시도해 주세요.` | Pull to refresh. |

A household configured at build time (`SPIRA_HOUSEHOLD_ID`, for example the household made by the Server's demo home script) opens directly on Main; setup is skipped. `SPIRA_FIRST_RUN=1` forces setup.

The order on Main is the one this phone shared, else the newest order that is not `closed` (in progress or with open cards, also when shared from another phone or the presenter). Closed orders (for example the demo home's past orders) are not shown as the current order; they appear under 최근 이 집의 기억.

The bottom navigation has three tabs, in order: `준비` (Main), `우리 집`, `캘린더`. The selected tab has a now-soft pill behind its filled icon and a now-ink label. Icons: a card with a check (준비), a house (우리 집), a calendar (캘린더).

## Setup (first run)

One step per screen, one primary button per step. After Welcome, the body shows `1 / 4` through `4 / 4` above the step title. [setup.dart](lib/features/setup.dart)

| Step | Title and text | Controls | Request |
| --- | --- | --- | --- |
| Welcome | Larger `SpiraMark` and `온라인 주문을 보고, 그날에 맞춰 집을 미리 준비해요.` | `시작하기` | None. |
| 1. Google | `Google 계정으로 시작` and `앞으로 14일의 일정을 참고해 준비할게요.` With no client, `Google 캘린더` and `Google 연결 없이 시작할 수 있어요.` | `Google로 계속` with secondary `건너뛰기`. With no client, `건너뛰기` is the only action. | Google sign-in and calendar read on the phone. |
| 2. Household types | `가구 유형` with groups `인원`, `구성`, `생활 단계`, `근무 형태`, and `반려동물`. Options and pick limits come from the bundled contract catalog. Selected chips use F2 ink fill and paper text and retain their size. | `우리 집 만들기` is disabled when the selection is empty or blocked. | `POST /v1/households {household_types}` and `PUT …/profile`. A 422 shows the Server's Korean reason when available or `함께 선택할 수 없는 가구 유형이에요.` |
| 3. Connection code | `집 허브 연결 코드`; `이 코드를 집 허브에 입력하세요`; the `hub_api_key` from the creation response, shown once | `연결 코드 복사` → `연결 코드를 복사했어요`; `다음` | None. The code is entered on the Hub by a person. |
| 4. Devices | `집 기기 확인`; `기기별로 맡길지는 집 허브가 연결되면 고를 수 있어요.` beneath the heading, followed by the read-only fixed demo home device list and its delegation exceptions (see 우리 집). | `저장` stays disabled during inventory load and if loading fails. | Calendar sync after the household exists (see Calendar). |

After step 4 the App opens Main.

Canceling Google sign-in or authorization keeps step 1 visible with no error. Another sign-in or authorization failure shows `Google에 연결하지 못했어요. 건너뛰고 나중에 캘린더에서 연결할 수 있어요.` A calendar read failure shows `캘린더를 동기화하지 못했어요.` Server sync uses the messages under Calendar. A setup save failure shows `설정을 저장하지 못했어요. 다시 시도해 주세요.`

Step 2 shows the first applicable blocked reason directly above `우리 집 만들기`, in the order below. Rare combinations are allowed without a message. [Household type contract](../contracts/kb/household_types.json)

| Blocked selection | Inline message |
| --- | --- |
| The size cannot fit the chosen composition | `선택한 가구 구성에 맞게 인원을 늘려 주세요.` |
| Roommates with a couple, any child category, parents with adult children, or three generations | `룸메이트·셰어하우스는 가족 구성과 함께 고를 수 없어요.` |
| Dual income without a couple | `맞벌이는 부부·커플과 함께 골라 주세요.` |
| Retirement with dual income or remote work | `은퇴·노년은 맞벌이 또는 재택근무와 함께 고를 수 없어요.` |

## 준비 (Main)

Sources include [preparations.dart](lib/features/preparations.dart), [live_preparation.dart](lib/features/live_preparation.dart), [order_extraction.dart](lib/features/order_extraction.dart) and [memory_sheet.dart](lib/features/memory_sheet.dart).

```text
+----------------------------------+
|              SPIRA               |
| 주문                              |
| No order: large upload box (+)   |
|   주문 분석하기                     |
|   최근 이 집의 기억 (cards or steps)  |
| After a share: [ 주문 분석하기 ]     |
| Order area (wait / items /       |
|   collapsed row)                 |
| Card (intent lead, lines)        |
| or memory sheet                  |
+----------------------------------+
| 준비 | 우리 집 | 캘린더              |
+----------------------------------+
```

### Order area states (M1–M5)

| State | Data | What shows | Controls |
| --- | --- | --- | --- |
| No order yet (Android) | — | `쇼핑 앱에서 주문 화면을 공유하면, 그 주문에 맞춰 집을 준비해요.` / `주문 화면을 캡처하고 공유 메뉴에서 SPIRA를 선택해 주세요.` | `주문 분석하기` (gallery, 1–3 images). |
| No order yet (other) | — | `주문 화면을 보내면 필요한 준비를 찾아드려요.` | `주문 분석하기`. |
| No order yet, images can be picked (Android gallery, web file picker) | — | A raised entry with a `+` circle, `주문 분석하기` and `온라인 주문 화면 캡처를 올려 주세요 (1~3장)`. A new household sees the three introduction lines below it. | Tap the box. |
| Sending | Upload in flight | `공유한 주문을 보내는 중이에요…` | None. |
| Offline share | Upload queued | `연결되면 공유한 주문을 보낼게요.` | Sent automatically on reconnect. |
| Share rejected | 4xx from `POST /v1/orders` or image checks | One of `주문 화면을 한 번에 1~3장 공유해 주세요.`, `이미지 한 장은 5MB 이하여야 해요.`, `JPG 또는 PNG 주문 화면을 공유해 주세요.`, `서버가 이미지를 읽을 수 없어요. 새 캡처를 공유해 주세요.`, `공유한 이미지를 열 수 없어요. 주문 화면을 다시 공유해 주세요.`; gallery: `사진을 1~3장 골라 주세요.`, `선택한 사진을 열 수 없어요. 다시 골라 주세요.`; generic `주문을 보내지 못했어요. 다시 시도해 주세요.` | `다시 시도`, `다시 보내기`, `선택 취소`. |
| Analysis (M2) | Episode `received` or `reading` | `받았어요` or `분석 결과를 기다리고 있어요`, a progress bar and a large local photo when available. Server intent appears below the photo when supplied. | Select the displayed photo from the thumbnails when multiple were shared. |
| Read failed | Episode `read_failed` | `읽지 못했어요. 다시 보내 주세요` | Share again. |
| Items, no card (M3, M4a) | Episode judged, no card | `안내만 띄워 뒀어요` when there is guidance, else `이번엔 준비할 게 없어요`; guidance; `확인했어요` takes Main back to the upload box (the order stays in the history), `품목 N개`, item names and quantities, and `가린 품목 N개` when masked. | None. |
| Live card (M5) | Open card for the order | Collapsed row with a 32 × 40 thumbnail when a local screenshot is available, `주문 N개`, up to three item names from the card's rationale and the remaining count, and a chevron. Falls back to the first item or `가린 품목 N개`. | Tap the summary or chevron to toggle the full order. Tap the thumbnail (`주문 사진 크게 보기`) to open the submitted screenshots full screen. Zoom or pan, use `이전 사진` or `다음 사진` for multiple screenshots, and dismiss with `닫기`. |

The analysis bar fills by stage: received 15 %, items read 40 %, intent found
70 %, card 100 %. Between results it creeps toward the next stage without
reaching it; with reduced motion it only steps. No percentage or stage name is
shown. The large photo keeps its own shape (at most 420 px tall) with
thumbnails right below it.
[order_extraction.dart](lib/features/order_extraction.dart)

Item guidance uses `item_tasks[]` and displays each task once in the order its
item type first appears. The header shows the item type and guidance kind.
Below it are the Server's text and the state, such as
`택배가 들어오면 보여 드려요` or `냉장고에 띄웠어요`.

### Card (M4b, M6–M8)

Data: `GET /v1/households/{id}/cards`. Text is the Server's template text, verbatim.

| Region | What shows |
| --- | --- |
| Lead | Above it, one small line for the calendar event the card prepares for: `{M}월 {D}일 ({요일}) {HH:MM} · {title}` from the phone's calendar via the rationale's `calendar_event_id` for this card; `{요일} {HH:MM} 일정` from the rationale's evidence when the phone no longer has the event; no line when the card has no event. Then `card.text`, the Server's intent sentence, in the hero role (title role when long), on a raised panel. It stays the same from the plan until the card closes: no time lead, progress count or bar, and no house plan. |
| Card status | `요청함` while a stop is pending; `이 준비가 중지됐어요.` when stopped; control errors (below). |
| Each line | Left: weekday and time or trigger, timing relation for times, line text, restore outcome and Server note. Right: state symbol and text, `요청함` while pending, and the switch where allowed. |
| Current step | The lines of the house's latest step use the now colour (background, timing): among started lines, those with the latest scheduled time, else first execution time from the rationale. A line from an earlier step that still runs keeps `진행 중` without the colour; a line that finished at once still gets it, so the colour moves with the presenter page's steps. |
| Stop | `멈추기` above the lines when the card offers `stop`, or `멈추기 다시 요청` after an unconfirmed stop. |

Line state words ([design_vocabulary.g.dart](lib/design_vocabulary.g.dart) `lineWords`): `held` `시간을 기다리는 중`, `scheduled` `예정됨`, `running` `진행 중`, `done` `완료`, `partial` `일부 완료`, `failed` `실패`, `unknown` `결과 확인 불가`, `blocked` `실행하지 못함`, `user_changed` `직접 바꾸셨어요`, `off` `꺼짐`, `stopped` `중지됨`, `cancelled` `취소됨`, `dropped` `준비하지 않음`. Restore outcomes (`endWords`): `restored` `원래대로 돌렸어요`, `kept_user_change` `바꾸신 그대로 두었어요`, `restore_failed` `복원 실패 또는 결과 확인 불가`, `withheld` `행사 끝을 확인하지 못해 안전 설정을 그대로 두었어요.`

**Controls** (M7a):

| Control | Shown when | Sends | Immediate response | Confirmed by |
| --- | --- | --- | --- | --- |
| Line switch off | Line not finished (also while running) | `POST /v1/cards/{id}/reactions {line_off, task_id}` | `요청함` | Next card read shows `off`. |
| Line switch on | Line off and not started | `… {line_on, task_id}` | `요청함` | Next card read. A 409 (already started) removes the switch: `이미 시작된 항목은 바꿀 수 없어요.` |
| `멈추기` | Card offers stop | Opens the stop confirmation | — | — |

Errors: `준비 항목 변경을 확인하지 못했어요.`, `중지 요청을 확인하지 못했어요.` When the Server does not serve reactions (404): `아직 이 서버에서는 끌 수 없어요`, the control is restored and not retried.

**Stop confirmation**: `이 준비를 멈출까요?` / `이 카드의 준비만 멈춰요.`; `취소`, `멈추기` → `{stop}` reaction.

**Notifications**: a new or newly timed card raises one local notification titled `준비 카드` when the card's `notify` is set, deduplicated by card and update time.

### Memory on Main (M9, M10)

With no current order or memory sheet, Main shows the large upload box
(at least 300 px tall, centred `+`, `주문 분석하기`, `온라인 주문 화면 캡처를 올려 주세요 (1~3장)`)
and below it **최근 기록**: three rows at most, memories first, then closed
orders without a card. A memory row has a bookmark, `M월 D일 · {event title}`
from the phone's calendar through the rationale (`M월 D일 · 준비` without one),
and its item types (`휘핑크림, 감자, 종이컵 외 6개`); tapping it opens the memory
sheet. An order row reads `M월 D일 · 주문` with its item types, or `품목 N개`
until the order detail is read. The App reads each listed order's detail (and a
memory's rationale) once. With nothing to list, the three intro lines show.

1. 온라인 주문 화면 캡처를 올려요
2. SPIRA가 그날에 맞는 준비를 정해요
3. 그날 집이 알아서 맞춰 움직여요

When the episode closes, live cards leave Main and the memory sheet takes their place until a new order is accepted or the user taps `확인` (`확인 상태를 저장하지 못했어요.` on failure). The Calendar keeps the marker either way.

Memory sheet ([memory_sheet.dart](lib/features/memory_sheet.dart)), one screen in four parts: the day and the event it prepared for (as on the card, else the card's date); the verdict `예상대로 쓰였어요` (match), `멈추셨어요` (stopped), `확인하지 못했어요` (unconfirmed) or `아직 판정 전`; `의도` with the intent sentence; `준비 N가지` with one row per line and one result on the right (the person's reaction when there was one: `꺼짐`, `사람이 바꿈`; else the house's: `완료`, `일부 완료`, `실패` …; touched rows on the surface colour); tapping a row opens its timing, restoration outcome and Server note (Main only, from the last observed card). Then `주문`: the first screenshot when this phone still has it (`주문 사진 크게 보기`), `{N}개 · {names} 외 {n}개`, and the full item list on tap. The phone keeps a 300 px copy of the first screenshot of its last six orders (`spira.order-shots.v1…`); the Server keeps none. On Main the order row above the sheet gives way to `주문 분석하기` only. Calendar reopens the sheet with episode and rationale data.

## 캘린더

Source: [calendar.dart](lib/features/calendar.dart), [sample_calendar.dart](lib/sample_calendar.dart).

```text
+----------------------------------+
|              SPIRA               |
| 2026년 10월          [오늘]  ‹  ›  |
| 예시 일정                          |
| 일 월 화 수 목 금 토                 |
| month grid: event and memory dots     |
| Day agenda: events, memories     |
+----------------------------------+
```

| Region | What shows | Data |
| --- | --- | --- |
| Month row | `{YYYY}년 {M}월`; `이전 달`, `다음 달`, `오늘` | Local. |
| Source line | `예시 일정` while samples are shown on a phone without a Google client. With a client, disconnected shows only the full-width `Google 계정으로 계속` button with a single-line label. Connected shows `Google 캘린더 연결됨` and `Google 연결 해제` on the same row. | Sample calendar; Google sign-in on the phone. |
| Grid | Weekdays `일 … 토`; today marked. Each day shows up to two events as small labels with the title cut to the cell (title and time in the tooltip), then `+N`; the accessible label counts additional events. A memory of this home is a small now-colour bookmark beside the date. | Events from Google or the samples; memories from closed episodes (date = the card's `starts_at` the App saw, else `shared_at`). |
| Day agenda | `M월 D일`; every event's full title with `종일` or times; a row per memory, newest first (bookmark, `{event title} · {verdict}`, the order's item types in one line, a chevron); `이날의 일정과 기억이 없어요.` when empty. | Same. |
| Memory open | Memory sheet below the agenda. A day with one memory opens it at once; tapping its row closes it, and with several the tapped one opens. `기억을 불러오는 중이에요`; failure `기억을 불러오지 못했어요.` with `다시 시도` | `GET /v1/episodes/{id}`, `…/rationale`. |

**Which events**: Google events when connected (they replace everything else, even when empty). In a fixture or preview build without Google, the replay's sample (생일 파티 on the replay's Saturday 14:00–18:00, plus ordinary events) under `예시 일정`. Against the real Server without Google, the App's own calendar: the demo home's events (지아 생일파티 🎂 in two days 14:00–17:00, 주간 팀 회의, 치과 예약, 요가, 부모님 저녁 식사), resolved on Server time once and stored on the phone. Today on the grid follows Server time.

**Editing** (real Server, no Google): `일정 추가` beside the day's date opens a sheet with `일정 이름`, the start and the end side by side (`26. 12. 22.(화)` over `오후 8:00`; the side being picked is orange) above one date-and-time dial in 5-minute steps, and `저장`. Moving the start keeps the length; the end may fall on a later day; tapping an event opens the same sheet titled `일정 수정` with `삭제`. Messages: `일정 이름을 적어 주세요.`, `끝나는 시각을 시작보다 늦게 골라 주세요.`

**Several days**: an event over several days is one bar across its cells in the month grid, titled on its first day and again at the start of each week row.

**Sync**: `PUT /v1/households/{id}/calendar` with the events that have not ended and start within 14 days of Server time, after each change. Against the real Server the App also reads `GET …/calendar` (ids and times, no titles) at most every 30 s of Server time and sends the list again when they differ, for example after **새로 시작**. Failures: `캘린더를 동기화하지 못했어요.`, `예시 일정을 보내지 못했어요.`, `일정을 보내지 못했어요.`

## 우리 집

Source: [our_home.dart](lib/features/our_home.dart), [house_plan.dart](lib/features/house_plan.dart).

| Region | What shows | Controls and data |
| --- | --- | --- |
| Devices `기기` | Whole-house plan with device artwork and names by room, labeled `예시 집`. Failure shows `집 기기를 불러오지 못했어요.` | Fixed demo home plan asset. |
| Excluded device | A tapped device fades and its icon gets a diagonal stroke once the Server stores it. No text. Tap again to bring it back. | `PUT …/exclusions` with the whole list; read with `GET …/exclusions` every 30 s of Server time. Later orders plan nothing on it. A demo reset clears the list. Without the route: `아직 이 서버에서는 바꿀 수 없어요`; failure: `기기 설정을 바꾸지 못했어요.` |
| Current devices | Devices of the house's latest step on each open card (the lines in the now colour on Main) get a now-colour outline and label, and their rooms are lit. The light moves step by step with Main. | Match the card ID, task ID, and device ID, type and room in the rationale. No line rows or controls. |
| Household types `가구 유형` | The chosen types as ink chips, read-only. | `수정` opens the full chip form with `저장` → `PUT …/profile` and `취소`. |

## Server routes the screens use

| Route | Screen | Served by the real Server on this branch | Without it |
| --- | --- | --- | --- |
| `POST /v1/households`, `PUT …/profile`, `PUT …/calendar` | Setup, 우리 집, 캘린더 | Yes | — |
| `GET …/profile` | 우리 집 | Yes | The saved types stay. |
| `GET …/calendar` | 캘린더 | Yes | The list is sent only when it changes. |
| `GET`, `PUT …/exclusions` | 우리 집 | Yes | `아직 이 서버에서는 바꿀 수 없어요`; no marks. |
| `POST /v1/orders` | 준비 | Yes | — |
| `GET …/cards` | 준비, 우리 집 | Yes | — |
| `GET /v1/episodes/{id}`, `…/rationale` | 준비, 캘린더, 우리 집 | Yes (readable from the start, stage by stage) | — |
| `GET …/episodes` | 준비, 캘린더 | Yes | Main runs from cards and the shared order; retried every 60 s; Calendar keeps memories the App saw close. |
| `POST /v1/cards/{id}/reactions` | 준비 | Yes | `아직 이 서버에서는 끌 수 없어요`; control restored. |
| `GET …/memory` | — | Yes | Not used by these screens. |

## Acceptance

The acceptance ids are in [spec.md](spec.md) §3 and the widget and controller tests are in [test/contract_flow_test.dart](test/contract_flow_test.dart). Not covered by an automated test: Android share-sheet delivery, Google sign-in, local notification display and TalkBack; these need an Android device.
