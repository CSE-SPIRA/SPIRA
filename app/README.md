# App

Status: ACTIVE. This is the entry point for running and testing SPIRA's Android
App. [App behavior and acceptance](spec.md) and
[shared payloads](../contracts/README.md) have their own specifications.

[Screen reference](screens.md)

Main shows the Server's analysis progress with the local order photo. Tap the
order summary above the preparation card to see items and guidance.
Cards and known episode history stay available when the Server has no episode list. The final memory stays on Main until
**확인** or a new accepted order. Its Calendar marker remains available.
Calendar shows a month of events and memory markers. Select a day to see its
agenda and open a memory. Our Home shows rooms with devices, lit while a preparation uses them, and
the household types with **수정**. Google connection is on Calendar.

## Run locally

Use Flutter 3.50 and the Android SDK. Start the
[contract fixture Server](../hub/README.md#contract-fixture-server) from the same
checkout. In a local `.env` under `app/`, set `SPIRA_BASE_URL` to its
Android-accessible origin and `SPIRA_PEER=fixture`. Use `SPIRA_PEER=server`
for a qualified team Server. An Android emulator can reach a local peer
through `10.0.2.2`. Debug builds allow HTTP.

```sh
flutter run -d <android-device-id> --dart-define-from-file=.env --dart-define=SPIRA_DEV_TOOLS=1
```

The local developer command enables the toolbar key in **우리 집** or when the
Server asks for a token, plus a qualifier on fixture runs. `SPIRA_DEV_TOOLS=1`
can also go in `.env`. For the default App, omit the flag and leave
`SPIRA_DEV_TOOLS` unset in `.env`. If the Server asks for authentication, use
**서버 연결에 필요한 접속 토큰 입력** below the top bar to enter the App bearer
token.

Set `SPIRA_HOUSEHOLD_ID` to open the household created by
`server/scripts/demo_home.py` directly. The App needs the Server URL and App
credentials to open that household. Set `SPIRA_FIRST_RUN=1` to run onboarding
even with a configured household.
Share one to three JPG or PNG screenshots from Android or
choose them from **주문 분석하기** on Main. During onboarding, copy the
connection code and enter it on the home Hub.

To enable Google Calendar, register `org.cse_spira.spira_app` and the signing
SHA-1 as an Android OAuth client, enable Calendar API, and set the Web client
ID in `SPIRA_GOOGLE_CLIENT_ID`. The App reads the primary calendar for 14 days
with read-only access. Add, edit or delete events on **캘린더**. These changes
stay on the phone and are applied to each Google read. The merged events for
the next 14 days go to the Server after each change, and again when
`GET …/calendar` shows other ids or times (for example after **새로 시작**).
Disconnect Google from **캘린더** to clear the phone's Google calendar edits.
Connect again to choose a Google account. While disconnected, fixture and
preview show **예시 일정** with the replay dates. With `SPIRA_PEER=server`, the
App starts from the demo home's calendar (`server/dev/home.demo.yaml`, resolved
on Server time like the Server's seed) and keeps it on the phone. Its events
for the next 14 days sync to the Server in the same way.
The Server tags the events after accepting the calendar and keeps no titles.
Household types shown on **우리 집** are read from the Server.
[Flutter Android sign-in setup](https://pub.dev/packages/google_sign_in_android)

## Local preview

From the repository root, use `app/scripts/browser-demo` for the fixture
preview. It requires Flutter, Python, `uv`, and `mosquitto`. The launcher
starts or reuses the demo stack and connects the App preview to the fixture
Server. Both launch modes pass `SPIRA_DEV_TOOLS=1`. Use **예시 주문으로 공유** or
**주문 분석하기** to send an order.
Use `--build-serve` to serve a built preview. Add `--first-run` to start
onboarding from an empty App, including when the fixture already has a
household. The first-run build skips Google, collects household types, shows
the connection code, and lets the user review the sample devices before
saving.

```sh
app/scripts/browser-demo --build-serve --first-run
```

With sample schedules, Calendar opens to the fixture's birthday month.
**오늘** jumps to the current month. Android share and Google sign-in require
Android.

## Phone in demo-shell

The same App code runs in the phone of the presenter page (`demo-shell`) as a
web build. `app/scripts/demo-shell-web` builds it into `app/build/web` with
`--base-href /demo/app/`, `SPIRA_PEER=server`, `SPIRA_HOUSEHOLD_ID` (default
`h_demo`, or `DEMO_HOUSEHOLD`) and `SPIRA_BASE_URL` = the shell origin +
`/demo/app-api` (default `http://127.0.0.1:8733`, or `DEMO_ORIGIN`). The shell
serves the build at `/demo/app/` and forwards the App's contract calls to the
Server with its own App token. The phone uses the default product build with
`SPIRA_DEV_TOOLS` unset. **주문 분석하기** opens the browser file picker there
and the gallery (`image_picker`) on Android. The shell serves the updated App
after a rebuild.

```sh
app/scripts/demo-shell-web
```

## Real phone for the demo

The demo phone uses the same `h_demo` household as the presenter page. Start
the stack with `bash server/scripts/demo_live.sh --lan`, which prints the App
address, then build and install the App on a phone connected with USB:

```sh
app/scripts/demo-phone-android <this Mac's address>
```

It is a profile build (HTTP to the demo shell allowed) with
`SPIRA_HOUSEHOLD_ID=h_demo`. Open the presenter page as `/demo?phone=0` to keep
the phone's place empty for a mirrored screen.

## Tests

From `app/`:

```sh
flutter test
flutter analyze --no-pub
```

Widget and unit tests use typed fake Server responses. Android delivery and
TalkBack require an Android runtime.

From `app/`, regenerate the fixed Main and Our Home plan after a demo inventory change
with `dart run scripts/build_demo_home_plan.dart`. The inventory test checks
the asset against `server/dev/home.demo.yaml`.

The F2 render tests cover 84 states at 400 × 900 logical pixels with a device
pixel ratio of 2 using local fixtures and Noto Sans KR.
To write an 800 × 1800 PNG for each state:

```sh
flutter test --no-pub --dart-define=SPIRA_WRITE_F2_SHOTS=true test/f2_render_test.dart
```

The output folder is `/private/tmp/app-f2-shots/`.

## Contract boundaries

- Android share redelivery is identified by its ordered content URIs and
  bytes. Gallery selection uses a distinct source identity per selection.
- Our Home shows the fixed demo plan as **예시 집**. Tapping a device leaves it
  out of SPIRA through `PUT …/exclusions`: later orders plan nothing on it, and
  a demo reset clears the list. Onboarding reviews the same fixed demo inventory with its `never`
  entries.
- Line reactions are sent from the Main card only.
  The App keeps accepted reactions pending until a card refresh confirms them.
  A reaction 404 restores the control and shows a message.
- A missing episode list falls back to direct reads of shared and known
  episodes. The App waits 60 seconds before trying the list again.
- Episode history omits card start and end timestamps. Calendar can locate
  a closed preparation by a start supplied by the card poll, or by the share
  day when the App never saw the card.
  Memory content comes from fresh episode and rationale reads.
