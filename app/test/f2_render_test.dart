import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_sign_in/google_sign_in.dart';
import 'package:http/http.dart' as http;
import 'package:spira_app/api/app_api.dart';
import 'package:spira_app/app_controller.dart';
import 'package:spira_app/contracts.dart' as wire;
import 'package:spira_app/features/labels.dart';
import 'package:spira_app/main.dart' show ConfigurationNotice;
import 'package:spira_app/platform/android_bridge.dart';
import 'package:spira_app/platform/google_calendar.dart';
import 'package:spira_app/f2_tokens.g.dart';
import 'package:spira_app/features/f2_style.dart';
import 'package:spira_app/features/house_plan.dart';
import 'package:spira_app/features/memory_sheet.dart';
import 'package:spira_app/platform/gallery.dart';
import 'package:spira_app/features/preparation_line.dart';

import 'contract_flow_test.dart'
    show
        Peer,
        TestAppAssets,
        TestImage,
        TestPlatform,
        TestStore,
        controller,
        fixture,
        lines,
        openApp,
        phase,
        stopButton,
        tapTab,
        tapText;

const _viewport = Size(400, 900);
const _devicePixelRatio = 2.0;
const _physicalSize = Size(800, 1800);
const _writeShots = bool.fromEnvironment('SPIRA_WRITE_F2_SHOTS');
const _cardStates = [
  'card-01-ready',
  'card-05-running',
  'card-05-running-demo-home',
  'card-07-partial',
  'card-08-failed',
  'card-12-off',
  'card-21-running-pending',
  'card-22-between-lines',
  'card-23-wait-guest-arrived',
  'card-32-stop-pending',
];

const _orderStates = [
  'order-01-fresh',
  'order-08-items',
  'order-10-intent',
  'order-23-pre-card-three-photos',
  'order-24-pre-card-one-photo',
  'order-12-no-card',
  'order-18-expanded',
  'order-20-photos',
];

const _homeStates = [
  'home-03-with-line',
  'home-06-excluded',
  'home-07-inventory-error',
];

const _memoryStates = [
  'memory-01-match',
  'memory-02-stopped',
  'memory-05-ack',
  'calendar-03-memory-dot',
];

const _calendarStates = [
  'calendar-01-new',
  'calendar-02-event',
  'calendar-04-agenda',
  'calendar-05-empty',
  'calendar-06-overflow',
  'calendar-07-all-day',
  'calendar-08-google',
  'calendar-09-google-empty',
  'calendar-10-sync-failed',
  'calendar-11-sample-failed',
  'calendar-12-memory-loading',
  'calendar-13-memory-failed',
  'calendar-14-own-calendar',
  'calendar-15-memory-ack-dot',
];

const _householdStates = <String, (List<String>, String?)>{
  'setup-07-household-empty': ([], null),
  'setup-08-household-size': (['3~4인'], null),
  'setup-09-household-size-block': (
    ['1인', '부부·커플'],
    '선택한 가구 구성에 맞게 인원을 늘려 주세요.',
  ),
  'setup-10-household-roommate': (
    ['3~4인', '부부·커플', '룸메이트·셰어하우스'],
    '룸메이트·셰어하우스는 가족 구성과 함께 고를 수 없어요.',
  ),
  'setup-11-household-dual': (['3~4인', '맞벌이'], '맞벌이는 부부·커플과 함께 골라 주세요.'),
  'setup-12-household-retired': (
    ['3~4인', '은퇴·노년', '재택근무'],
    '은퇴·노년은 맞벌이 또는 재택근무와 함께 고를 수 없어요.',
  ),
  'setup-13-household-rare': (['3~4인', '대학생', '재택근무'], null),
  'setup-14-household-ready': (['3~4인', '부부·커플', '영유아 자녀', '맞벌이'], null),
  'setup-15-profile-invalid': (['3~4인', '영유아 자녀'], null),
};

final _setupStates = [
  'setup-01-welcome',
  'setup-02-google-no-client',
  'setup-03-google',
  'setup-04-google-cancel',
  'setup-05-google-signin-failed',
  'setup-06-google-calendar-error',
  ..._householdStates.keys,
  'setup-16-connection-code',
  'setup-17-connection-copied',
  'setup-18-devices',
  'setup-19-setup-save',
  'setup-20-setup-save-error',
  'c-setup-devices-loading',
  'c-setup-devices-load-error',
];

const _exceptionStates = [
  'exceptions-01-invalid-url',
  'exceptions-02-restoring',
  'exceptions-03-token-required',
  'exceptions-04-token-dialog',
  'exceptions-05-token-save-error',
  'exceptions-06-unreachable',
  'exceptions-07-last-seen',
  'exceptions-08-storage-error',
  'exceptions-09-refresh-error',
  'exceptions-10-sending',
  'exceptions-11-queued',
  'exceptions-12-reject-count',
  'exceptions-13-reject-size',
  'exceptions-14-reject-format',
  'exceptions-15-reject-image',
  'exceptions-16-reject-open',
  'exceptions-17-gallery-count',
  'exceptions-18-gallery-read',
  'exceptions-19-retry',
  'exceptions-21-list-404',
  'exceptions-22-list-405',
  'exceptions-23-list-501',
  'exceptions-24-stored-household',
];

class _F2RenderBinding extends AutomatedTestWidgetsFlutterBinding {
  @override
  bool get disableShadows => !_writeShots;
}

void main() {
  _F2RenderBinding();
  setUpAll(() async {
    final font = FontLoader(f2Font);
    for (final weight in ['Regular', 'Medium', 'Bold', 'Black']) {
      font.addFont(
        rootBundle.load('packages/spira_fonts/NotoSansKR-$weight.otf'),
      );
    }
    await font.load();
  });

  for (final id in _cardStates) {
    testWidgets('F2 renders $id at 400 × 900', (tester) async {
      final data = fixture('card.v1.json');
      final line = lines(data).first;
      final summary = data['summary'] as Map<String, dynamic>;
      final running =
          id == 'card-05-running' || id == 'card-21-running-pending';
      final runningDemoHome = id == 'card-05-running-demo-home';
      final betweenLines = id == 'card-22-between-lines';
      final failed = id == 'card-08-failed';
      final orderImage = File('assets/example-order.png').readAsBytesSync();
      final platform = TestPlatform()
        ..orders.add(
          SharedOrder('f2-render-order', Peer.initialServerTime, [
            TestImage(preview: orderImage),
          ]),
        );
      final peer = Peer()
        ..episodes['ep_9031'] = (fixture('episode.json')
          ..['status'] = 'notified')
        ..upload = ((_) async =>
            Peer.response({'episode_id': 'ep_9031', 'status': 'received'}, 202))
        ..reaction = (_) async => Peer.response(data);

      if (running || failed) line['state'] = 'running';
      if (runningDemoHome) {
        final mood = lines(data)
            .singleWhere((line) => line['task_id'] == 't_mood#3');
        mood['state'] = 'running';
      }
      if (id == 'card-07-partial') {
        line['state'] = 'partial';
        summary['done'] = 1;
      }
      if (id == 'card-12-off') {
        line['state'] = 'off';
        line['checked'] = false;
        summary['total'] = 3;
      }
      if (betweenLines) {
        final next = lines(data)[1];
        line
          ..['state'] = 'done'
          ..['when'] = {'time': '2026-11-29T20:30:00+09:00'};
        next['when'] = {'time': '2026-11-29T20:50:00+09:00'};
        data
          ..['lines'] = [line, next]
          ..['starts_at'] = '2026-11-29T21:00:00+09:00'
          ..['text'] = '일요일 생일(디즈니 공주 테마)에 맞춰 집을 준비해 둘게요';
        summary
          ..['done'] = 1
          ..['total'] = 2;
      }
      if (id == 'card-23-wait-guest-arrived') {
        summary['waiting_for'] = 'guest_arrived';
      }
      peer.cards = [data];

      final app = controller(peer, platform: platform);
      final captureKey = GlobalKey();
      await _openRenderApp(tester, app, captureKey);

      if (failed) {
        // The switch on this frame requires an observed start.
        final update = phase(fixture('card.v1.json'), 1);
        lines(update).first
          ..['state'] = 'failed'
          ..['note'] = '허브가 받지 못한 할 일이에요';
        peer.cards = [update];
        await app.sync();
        await tester.pumpAndSettle();
      }
      if (id == 'card-21-running-pending') {
        final toggle = find.byType(F2LineSwitch).first;
        await tester.tap(toggle);
        await tester.pumpAndSettle();
        expect(tester.widget<F2LineSwitch>(toggle).value, isFalse);
        expect(tester.widget<F2LineSwitch>(toggle).onChanged, isNull);
        expect(find.text('요청함'), findsOneWidget);
      }
      if (id == 'card-32-stop-pending') {
        await tester.tap(stopButton);
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(FilledButton, '멈추기'));
        await tester.pumpAndSettle();
        expect(tester.widget<OutlinedButton>(stopButton).onPressed, isNull);
        expect(find.byType(F2LineSwitch), findsNothing);
        expect(find.text('요청함'), findsOneWidget);
      }

      final caption = find.text(_birthdaySummary);
      expect(caption, findsOneWidget);
      expect(
        tester
            .widget<Material>(find.byKey(const ValueKey('order-scan-line')))
            .type,
        MaterialType.transparency,
      );
      expect(tester.widget<Text>(caption).style?.fontFamily, f2Font);
      final thumbnail = find.byTooltip('주문 사진 크게 보기');
      expect(tester.getSize(thumbnail), const Size.square(f2TapSize));
      expect(tester.getSize(find.byKey(captureKey)), _viewport);
      expect(
        tester.getSize(stopButton).height,
        greaterThanOrEqualTo(f2TapSize),
      );
      final tabTargets = find.descendant(
        of: find.byKey(const ValueKey('home-tabs')),
        matching: find.byType(InkWell),
      );
      expect(tabTargets, findsNWidgets(3));
      for (var index = 0; index < 3; index++) {
        final size = tester.getSize(tabTargets.at(index));
        expect(size.width, greaterThanOrEqualTo(f2TapSize));
        expect(size.height, greaterThanOrEqualTo(f2TapSize));
      }
      if (running) {
        expect(
          find.byKey(
            const ValueKey<(String, String?, bool)>(('plan-room', '거실', true)),
          ),
          findsOneWidget,
        );
        expect(
          find.byKey(const ValueKey(('plan-device', 'cleaner_01', true))),
          findsOneWidget,
        );
        expect(
          find.byKey(
            const ValueKey<(String, String?, bool)>(('plan-room', '주방', false)),
          ),
          findsOneWidget,
        );
      }
      if (id == 'card-05-running') {
        final summaryText = tester.widget<Text>(caption);
        final summarySpans = (summaryText.textSpan! as TextSpan).children!;
        expect(summarySpans.first.toPlainText(), '주문 9개');
        expect(summarySpans.first.style?.fontWeight, FontWeight.w800);
        expect(summaryText.style?.fontWeight, FontWeight.w500);

        final timing = tester.widget<Text>(find.text('토 12:30 파티 전'));
        final timingSpans = (timing.textSpan! as TextSpan).children!;
        expect(timingSpans.first.toPlainText(), '토 12:30');
        expect(timingSpans.first.style?.fontWeight, FontWeight.w800);
        expect(timingSpans.first.style?.color, F2Tokens.nowInk);
        expect(timing.style?.fontWeight, FontWeight.w500);
        expect(timing.style?.color, F2Tokens.muted);

        final progress = tester.getRect(find.text('0/4'));
        final intent = tester.getRect(find.text(data['text'] as String));
        final stop = tester.getRect(
          find.descendant(of: stopButton, matching: find.byType(Ink)),
        );
        final rows = find.byType(PreparationLine);
        final divider = tester.getTopLeft(
          find.ancestor(
            of: rows.first,
            matching: find.byWidgetPredicate(
              (widget) =>
                  widget is Container &&
                  widget.decoration is BoxDecoration &&
                  (widget.decoration! as BoxDecoration).border != null,
            ),
          ),
        );
        expect(intent.top - progress.bottom, closeTo(F2Tokens.space12, .01));
        expect(stop.top - intent.bottom, closeTo(F2Tokens.space12, .01));
        expect(divider.dy - stop.bottom, closeTo(F2Tokens.space12, .01));
        final firstRow = tester.getRect(rows.first);
        expect(firstRow.top - divider.dy, closeTo(11, .01));
        expect(
          tester.getTopLeft(rows.at(1)).dy - firstRow.bottom,
          closeTo(F2Tokens.space4, .01),
        );
      }
      if (id == 'card-07-partial') {
        final fill = find.byWidgetPredicate(
          (widget) =>
              widget is FractionallySizedBox && widget.widthFactor == .25,
        );
        expect(fill, findsOneWidget);
      }
      if (betweenLines) {
        final lead = find.text('일 20:50 다음');
        final progress = find.text('1/2');
        expect(lead, findsOneWidget);
        expect(progress, findsOneWidget);
        expect(
          tester.getBottomLeft(lead).dy,
          lessThan(tester.getTopLeft(progress).dy),
        );
        expect(find.byType(HousePlan), findsNothing);
        expect(find.byType(PreparationLine), findsNWidgets(2));
      }
      if (failed) {
        final result = find.text('집이 0가지를\n해 뒀어요');
        expect(tester.getSize(result).height, greaterThan(64));
      }
      if (id == 'card-23-wait-guest-arrived') {
        expect(find.text('손님 도착을 기다리는 중'), findsOneWidget);
      }

      final plan = find.byType(HousePlan);
      final dots = find.descendant(
        of: plan,
        matching: find.byWidgetPredicate((widget) {
          if (widget is! DecoratedBox) return false;
          final decoration = widget.decoration;
          return decoration is BoxDecoration &&
              decoration.shape == BoxShape.circle &&
              decoration.color == F2Tokens.lineStrong;
        }),
      );
      if (runningDemoHome) {
        final names = find.descendant(
          of: plan,
          matching: find.byWidgetPredicate((widget) => widget is Text),
        );
        expect(
          tester.widgetList<Text>(names).map((text) => text.data),
          unorderedEquals(['현관', '거실', '주방', '다용도실', 'TV', '조명']),
        );
        final art = find.descendant(of: plan, matching: find.byType(PlanArt));
        expect(
          tester.widgetList<PlanArt>(art).map((art) => art.name),
          unorderedEquals([
            'room-entrance',
            'room-living_room-lit',
            'room-kitchen',
            'room-utility',
            'device-display-lit',
            'device-light-lit',
          ]),
        );
        expect(dots, findsNWidgets(12));
        for (var index = 0; index < 12; index++) {
          expect(tester.getSize(dots.at(index)), const Size.square(6));
        }
        expect(find.bySemanticsLabel('다른 기기 4대'), findsOneWidget);
        expect(find.bySemanticsLabel('다른 기기 6대'), findsOneWidget);
        expect(find.bySemanticsLabel('다른 기기 1대'), findsNWidgets(2));
        Finder room(String name, {bool lit = false}) => find.byKey(
          ValueKey<(String, String?, bool)>(('plan-room', name, lit)),
        );
        final entrance = tester.getRect(room('현관'));
        final living = tester.getRect(room('거실', lit: true));
        final kitchen = tester.getRect(room('주방'));
        final utility = tester.getRect(room('다용도실'));
        expect(entrance.top, living.top);
        expect(kitchen.top, utility.top);
        expect(kitchen.top - entrance.bottom, 6);
      }

      await _capture(tester, captureKey, id);

      if (runningDemoHome) {
        final fullHeight = tester.getSize(plan).height;
        await tester.pumpWidget(const SizedBox.shrink());
        await _openRenderApp(
          tester,
          controller(peer),
          captureKey,
          assets: _SevenDeviceHomePlan(),
        );
        expect(dots, findsNWidgets(5));
        expect(tester.getSize(plan).height, closeTo(fullHeight, 4));
      }
    });
  }

  for (final id in _orderStates) {
    testWidgets('F2 renders $id at 400 × 900', (tester) async {
      final peer = Peer();
      final platform = TestPlatform();
      final captureKey = GlobalKey();
      final photo = File('assets/example-order.png').readAsBytesSync();
      const birthday = 'ep_9031';
      const groceries = 'ep_9150';
      final reading = id == 'order-08-items' || id == 'order-10-intent';
      final receiving = id.startsWith('order-23') || id.startsWith('order-24');
      final noCard = id == 'order-12-no-card';
      if (id != 'order-01-fresh') {
        final episodeId = noCard ? groceries : birthday;
        final episode = fixture('episode.json', episode: episodeId);
        peer.episodes[episodeId] = episode;
        if (!noCard) {
          episode['status'] = receiving
              ? 'received'
              : reading
              ? 'reading'
              : 'notified';
          if (reading || receiving) episode['card_ids'] = [];
          if (receiving) {
            episode
              ..['item_count'] = 0
              ..['items'] = []
              ..['item_tasks'] = [];
          }
          if (id != 'order-10-intent' && (reading || receiving)) {
            peer.rationales.remove(birthday);
          }
          if (!reading && !receiving) peer.cards = [fixture('card.v1.json')];
          if (id == 'order-18-expanded') {
            for (final task in episode['item_tasks'] as List) {
              (task as Map)['state'] = 'done';
            }
          }
          final count = id.startsWith('order-23')
              ? 3
              : id == 'order-20-photos'
              ? 2
              : 1;
          _share(peer, platform, episodeId, List.filled(count, photo));
        }
      }

      final app = controller(
        peer,
        platform: platform,
        gallery: () async => const <GalleryImage>[],
      );
      await _openRenderApp(tester, app, captureKey);

      if (id == 'order-01-fresh') {
        expect(find.byKey(const ValueKey('upload-box')), findsOneWidget);
        expect(find.text('온라인 주문 화면 캡처를 올려요'), findsOneWidget);
      }
      if (reading || receiving) {
        expect(find.text(reading ? '분석 결과를 기다리고 있어요' : '받았어요'), findsOneWidget);
        expect(
          find.byKey(const ValueKey('order-progress-track')),
          findsOneWidget,
        );
        expect(find.byKey(const ValueKey('order-photos')), findsOneWidget);
        expect(find.textContaining('품목 '), findsNothing);
        expect(find.text('일정과 지난 주문을 살펴봤어요'), findsNothing);
      }
      if (id == 'order-10-intent') {
        final intent = find.text(_intent(peer));
        expect(intent, findsOneWidget);
        expect(
          tester.getTopLeft(intent).dy,
          greaterThanOrEqualTo(tester.getBottomLeft(find.byType(Image)).dy),
        );
      }
      if (id.startsWith('order-23')) {
        expect(find.text('1/3'), findsOneWidget);
        expect(find.bySemanticsLabel('사진 3 보기'), findsOneWidget);
      }
      if (id.startsWith('order-24')) {
        expect(find.text('1/1'), findsNothing);
        expect(find.bySemanticsLabel('사진 1 보기'), findsNothing);
      }
      if (noCard) {
        expect(find.text('이 주문은 집에서 따로 준비할 게 없어요'), findsOneWidget);
        expect(find.text('품목 6개'), findsOneWidget);
        expect(find.text('바지락 냉장고에 손질 안내'), findsOneWidget);
      }
      if (id == 'order-18-expanded') {
        await tester.tap(find.text(_birthdaySummary));
        await tester.pumpAndSettle();
        expect(find.text('품목 9개'), findsOneWidget);
        expect(find.text('냉장고에 띄웠어요'), findsNWidgets(2));
        expect(find.bySemanticsLabel('사진 1 보기'), findsOneWidget);
      }
      if (id == 'order-20-photos') {
        await tester.tap(find.byTooltip('주문 사진 크게 보기'));
        await tester.pumpAndSettle();
        final previous = find.widgetWithText(TextButton, '‹');
        final button = tester.widget<TextButton>(previous);
        expect(button.onPressed, isNull);
        expect(
          button.style!.backgroundColor!.resolve({WidgetState.disabled}),
          F2Tokens.night,
        );
        expect(tester.getSize(previous), const Size.square(f2TapSize));
        expect(find.text('1/2'), findsOneWidget);
      }
      await _capture(tester, captureKey, id);
    });
  }

  for (final id in _homeStates) {
    testWidgets('F2 renders $id at 400 × 900', (tester) async {
      final peer = Peer();
      if (id == 'home-03-with-line') {
        peer.episodes['ep_9031'] = fixture('episode.json')
          ..['status'] = 'notified';
        final card = fixture('card.v1.json');
        ((card['lines'] as List).first as Map)['state'] = 'running';
        peer.cards = [card];
      }
      final error = id == 'home-07-inventory-error';
      final app = controller(peer);
      if (error) {
        app.householdTypes.addAll(['3~4인', '부부·커플', '영유아 자녀', '맞벌이']);
      }
      final captureKey = GlobalKey();
      await _openRenderApp(
        tester,
        app,
        captureKey,
        assets: error ? _BrokenHomePlan() : null,
      );
      await tapTab(tester, '우리 집');
      expect(find.byType(Switch), findsNothing);
      if (error) {
        expect(find.text('집 기기를 불러오지 못했어요.'), findsOneWidget);
        expect(find.byType(HousePlan), findsNothing);
        expect(find.text('가구 유형'), findsOneWidget);
      } else {
        expect(find.byType(HousePlan), findsOneWidget);
        expect(
          find.byKey(const ValueKey(('plan-device', 'rice_cooker_01', false))),
          findsOneWidget,
        );
        expect(find.textContaining('안 맡김'), findsNothing);
        if (id == 'home-06-excluded') {
          for (final device in ['display_01', 'speaker_01']) {
            await tester.tap(
              find.byKey(ValueKey(('plan-device', device, false))),
            );
            await tester.pumpAndSettle();
          }
          expect(
            find.byKey(const ValueKey(('plan-device-excluded', 'display_01'))),
            findsOneWidget,
          );
        }
      }
      if (id == 'home-03-with-line') {
        expect(find.text('이 준비 끄기'), findsNothing);
        expect(
          find.byKey(
            const ValueKey<(String, String?, bool)>(('plan-room', '거실', true)),
          ),
          findsOneWidget,
        );
      }
      if (!error) {
        expect(
          find.byKey(const ValueKey('household-types-summary')),
          findsOneWidget,
        );
        expect(find.byType(FilterChip), findsNothing);
        expect(find.text('Google 캘린더'), findsNothing);
      }
      await _capture(tester, captureKey, id);
    });
  }

  for (final id in _memoryStates) {
    testWidgets('F2 renders $id at 400 × 900', (tester) async {
      final peer = Peer()
        ..episodes['ep_9031'] = (fixture('episode.json')
          ..['status'] = 'notified')
        ..cards = [fixture('card.final.json')];
      final platform = TestPlatform();
      _share(peer, platform, 'ep_9031', [
        File('assets/example-order.png').readAsBytesSync(),
      ]);
      final app = controller(
        peer,
        platform: platform,
        gallery: () async => const <GalleryImage>[],
      );
      final captureKey = GlobalKey();
      await _openRenderApp(tester, app, captureKey);
      peer.birthday['status'] = 'closed';
      peer.cards = [];
      final rationale = fixture('rationale.json');
      if (id == 'memory-02-stopped') {
        (rationale['observations'] as List)
                .cast<Map<String, dynamic>>()
                .first['verdict'] =
            'stopped';
      }
      peer.rationales['ep_9031'] = rationale;
      await app.sync();
      await tester.pumpAndSettle();

      final note = find.text('사용자가 조명을 바꿔 현재 상태를 유지했어요');
      final time = find.text('토 12:30 파티 전');
      expect(note, findsOneWidget);
      expect(time, findsOneWidget);
      expect(find.text('원래대로 돌렸어요'), findsOneWidget);
      expect(app.cards, isEmpty);
      if (id == 'memory-05-ack' || id == 'calendar-03-memory-dot') {
        await tapText(tester, '확인');
        expect(find.byType(MemorySheet), findsNothing);
        expect(find.byKey(const ValueKey('upload-box')), findsOneWidget);
        expect(
          find.byKey(const ValueKey('recent-memory-ep_9031')),
          findsOneWidget,
        );
      }
      if (id == 'calendar-03-memory-dot') {
        await tapTab(tester, '캘린더');
        expect(
          find.byKey(const ValueKey('memory-dot-ep_9031')),
          findsOneWidget,
        );
        await tapText(tester, '준비 기억');
        expect(find.text('예상대로 쓰였어요'), findsOneWidget);
        expect(note, findsNothing);
        expect(time, findsNothing);
        expect(find.text('원래대로 돌렸어요'), findsNothing);
        expect(find.text('확인'), findsNothing);
      } else if (id != 'memory-05-ack') {
        expect(find.text(_birthdaySummary), findsOneWidget);
        expect(
          find.text(id == 'memory-02-stopped' ? '멈추셨어요' : '예상대로 쓰였어요'),
          findsOneWidget,
        );
        expect(find.text('확인'), findsOneWidget);
      }
      await _capture(tester, captureKey, id);
    });
  }

  for (final id in _calendarStates) {
    testWidgets('F2 renders $id at 400 × 900', (tester) async {
      await _renderCalendar(tester, id);
    });
  }

  for (final id in _setupStates) {
    testWidgets('F2 renders $id at 400 × 900', (tester) async {
      await _renderSetup(tester, id);
    });
  }

  for (final id in _exceptionStates) {
    testWidgets('F2 renders $id at 400 × 900', (tester) async {
      await _renderException(tester, id);
    });
  }
}

const _birthdaySummary = '주문 9개 케이크 토퍼, 고깔모자, 풍선 외 6개';

String _intent(Peer peer) =>
    (peer.rationales['ep_9031']!['intents'] as List)
            .cast<Map<String, dynamic>>()
            .first['intent_text']
        as String;

void _share(
  Peer peer,
  TestPlatform platform,
  String episodeId,
  List<Uint8List> images,
) {
  platform.orders.add(
    SharedOrder('f2-render-order', Peer.initialServerTime, [
      for (final image in images) TestImage(preview: image),
    ]),
  );
  peer.upload = (_) async =>
      Peer.response({'episode_id': episodeId, 'status': 'received'}, 202);
}

Future<void> _renderCalendar(WidgetTester tester, String id) async {
  const october = '2026-10-17';
  final today = seoulDay(DateTime.now().toIso8601String());
  final todayKey = today.toIso8601String().substring(0, 10);
  final currentMonth =
      id == 'calendar-02-event' || id == 'calendar-09-google-empty';
  const memoryStates = {
    'calendar-12-memory-loading',
    'calendar-13-memory-failed',
    'calendar-15-memory-ack-dot',
  };
  final realAnchor = id == 'calendar-14-own-calendar';
  final readsGoogle =
      currentMonth ||
      const {
        'calendar-06-overflow',
        'calendar-07-all-day',
        'calendar-08-google',
        'calendar-10-sync-failed',
      }.contains(id);
  final peer = Peer()..failCalendar = id == 'calendar-11-sample-failed';
  if (memoryStates.contains(id)) {
    peer.episodes['ep_9031'] = fixture('episode.json')..['status'] = 'notified';
    peer.rationales['ep_9031'] = fixture('rationale.json');
    peer.cards = [fixture('card.final.json')];
  }

  final allDay = id == 'calendar-07-all-day';
  final day = currentMonth ? todayKey : october;
  final nextDay = DateTime.parse('${day}T00:00:00Z')
      .add(const Duration(days: 1));
  final nextKey = nextDay.toIso8601String().substring(0, 10);
  final events = [
    if (id != 'calendar-09-google-empty')
      GoogleCalendarEvent(
        id: 'party',
        title: '지아 생일파티 🎂',
        start: allDay ? '${day}T00:00:00+09:00' : '${day}T14:00:00+09:00',
        end: allDay ? '${nextKey}T00:00:00+09:00' : '${day}T17:00:00+09:00',
        allDay: allDay,
      ),
    if (id == 'calendar-06-overflow')
      wire.CalendarEvent(
        id: 'family',
        title: '가족 모임',
        start: '${day}T18:00:00+09:00',
        end: '${day}T19:00:00+09:00',
      ),
    if (allDay)
      GoogleCalendarEvent(
        id: 'midnight',
        title: '야간 일정',
        start: '${nextKey}T00:00:00+09:00',
        end:
            '${nextDay.add(const Duration(days: 1)).toIso8601String().substring(0, 10)}T00:00:00+09:00',
        allDay: false,
      ),
  ];
  final app = controller(
    peer,
    fixture: !realAnchor,
    calendar: readsGoogle
        ? ({required interactive}) async => wire.Calendar(events: events)
        : null,
  );
  final captureKey = GlobalKey();
  await _openRenderApp(tester, app, captureKey);
  if (readsGoogle) {
    peer.failCalendar = id == 'calendar-10-sync-failed';
    await app.connectGoogle();
    await tester.pumpAndSettle();
  }
  if (memoryStates.contains(id)) {
    peer.birthday['status'] = 'closed';
    peer.cards = [];
    await app.sync();
    await tester.pumpAndSettle();
    if (id == 'calendar-15-memory-ack-dot') {
      await tapText(tester, '확인');
    }
  }
  await tapTab(tester, '캘린더');
  if (readsGoogle && !currentMonth) {
    final monthsBack = (today.year - 2026) * 12 + today.month - 10;
    for (var index = 0; index < monthsBack.abs(); index++) {
      await tester.tap(find.byTooltip(monthsBack > 0 ? '이전 달' : '다음 달'));
      await tester.pumpAndSettle();
    }
  }

  Future<void> select(String date) async {
    final target = find.byKey(ValueKey(date));
    final size = tester.getSize(target);
    expect(size.width, greaterThanOrEqualTo(f2TapSize));
    expect(size.height, greaterThanOrEqualTo(f2TapSize));
    await tester.tap(target);
    await tester.pumpAndSettle();
  }

  final reply = Completer<http.Response>();
  final pendingMemory = id == 'calendar-12-memory-loading';
  final failedMemory = id == 'calendar-13-memory-failed';
  if (id == 'calendar-04-agenda') {
    await select('2026-10-20');
    expect(find.text('예방접종'), findsOneWidget);
    await select(october);
  } else if (id == 'calendar-05-empty') {
    await select('2026-10-18');
    expect(find.text('이날의 일정과 기억이 없어요.'), findsOneWidget);
  } else if (readsGoogle && !currentMonth) {
    if (allDay) {
      await select(nextKey);
      expect(find.text('00:00~00:00'), findsOneWidget);
      expect(find.text('종일'), findsNothing);
    }
    await select(october);
  } else if (memoryStates.contains(id)) {
    await select(october);
    expect(find.byKey(const ValueKey('memory-dot-ep_9031')), findsOneWidget);
    if (pendingMemory || failedMemory) {
      peer.readRationale = () => reply.future;
      await tapText(tester, '준비 기억');
      if (failedMemory) {
        reply.complete(
          Peer.response({'code': 'not_found', 'message': 'missing'}, 404),
        );
        await tester.pumpAndSettle();
        expect(find.text('기억을 불러오지 못했어요.'), findsOneWidget);
        expect(find.text('다시 시도'), findsOneWidget);
      } else {
        expect(find.text('기억을 불러오는 중이에요'), findsOneWidget);
      }
    }
  }

  if (currentMonth) {
    expect(find.byKey(const ValueKey('calendar-today')), findsOneWidget);
  }
  if (id == 'calendar-06-overflow') {
    expect(find.text('가족 모임'), findsOneWidget);
    expect(find.byKey(const ValueKey('event-family')), findsNothing);
  }
  if (allDay) expect(find.text('종일'), findsOneWidget);
  if (realAnchor) {
    expect(peer.calendars.single.events, hasLength(5));
    expect(peer.calendars.single.events.first.title, '지아 생일파티 🎂');
    expect(find.text('일정 추가'), findsOneWidget);
    expect(find.text('예시 일정'), findsNothing);
  }
  if (readsGoogle) expect(find.text('예시 일정'), findsNothing);
  if (peer.failCalendar) {
    expect(
      find.text(readsGoogle ? '캘린더를 동기화하지 못했어요.' : '예시 일정을 보내지 못했어요.'),
      findsOneWidget,
    );
  }
  await _capture(tester, captureKey, id);
  if (pendingMemory) reply.complete(Peer.response(peer.rationales['ep_9031']));
  if (failedMemory) {
    peer.readRationale = null;
    await tapText(tester, '다시 시도');
    expect(find.byType(MemorySheet), findsOneWidget);
  }
  await tester.pumpAndSettle();
}

Future<void> _renderSetup(WidgetTester tester, String id) async {
  final peer = _RenderPeer()..invalidProfile = id == 'setup-15-profile-invalid';
  final store = _RenderStore();
  final waiting = id == 'c-setup-devices-loading';
  final broken = id == 'c-setup-devices-load-error';
  final loadingPlan = _DelayedHomePlan();
  final app = controller(
    peer,
    setup: true,
    store: store,
    calendar: id == 'setup-02-google-no-client'
        ? null
        : ({required interactive}) async {
            if (id == 'setup-04-google-cancel') {
              throw const GoogleSignInException(
                code: GoogleSignInExceptionCode.canceled,
              );
            }
            if (id == 'setup-05-google-signin-failed') {
              throw const GoogleAuthorizationException('Test failure');
            }
            if (id == 'setup-06-google-calendar-error') {
              throw StateError('Calendar unavailable');
            }
            return wire.Calendar(events: []);
          },
  );
  final captureKey = GlobalKey();
  await _openRenderApp(
    tester,
    app,
    captureKey,
    assets: waiting
        ? loadingPlan
        : broken
        ? _BrokenHomePlan()
        : null,
  );
  if (id != 'setup-01-welcome') await tapText(tester, '시작하기');
  if (const ['setup-04', 'setup-05', 'setup-06'].any(id.startsWith)) {
    await tapText(tester, 'Google로 계속');
    expect(app.step, SetupStep.calendar);
    if (id.startsWith('setup-05')) {
      expect(find.textContaining('Google에 연결하지 못했어요.'), findsOneWidget);
    } else if (id.startsWith('setup-06')) {
      expect(find.text('캘린더를 동기화하지 못했어요.'), findsOneWidget);
    } else {
      expect(app.calendarError, isNull);
    }
  }

  if (_householdStates[id] case (final types, final blocked)?) {
    await tapText(tester, '건너뛰기');
    for (final type in types) {
      final chip = find.widgetWithText(FilterChip, type);
      final before = tester.getSize(chip);
      expect(before.width, greaterThanOrEqualTo(f2TapSize));
      expect(before.height, greaterThanOrEqualTo(f2TapSize));
      await tapText(tester, type);
      expect(tester.widget<FilterChip>(chip).selected, isTrue);
      expect(tester.getSize(chip), before);
    }
    final create = find.widgetWithText(FilledButton, '우리 집 만들기');
    expect(
      tester.widget<FilledButton>(create).onPressed == null,
      types.isEmpty || blocked != null,
    );
    if (blocked != null) expect(find.text(blocked), findsOneWidget);
    if (peer.invalidProfile) {
      await tapText(tester, '우리 집 만들기');
      expect(find.text('가구 인원과 구성의 조합을 확인해 주세요'), findsOneWidget);
    }
    await tester.ensureVisible(create);
    await tester.pumpAndSettle();
  }

  if (id.startsWith('c-setup') ||
      const [
        'setup-16',
        'setup-17',
        'setup-18',
        'setup-19',
        'setup-20',
      ].any(id.startsWith)) {
    await tapText(tester, '건너뛰기');
    await tapText(tester, '2인');
    await tapText(tester, '우리 집 만들기');
    expect(find.text('집 허브 연결 코드'), findsOneWidget);
    if (id.startsWith('setup-17')) {
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        (_) async => null,
      );
      addTearDown(
        () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          SystemChannels.platform,
          null,
        ),
      );
      await tapText(tester, '연결 코드 복사');
      expect(find.text('연결 코드를 복사했어요'), findsOneWidget);
    } else if (!id.startsWith('setup-16')) {
      await tapText(tester, '다음');
      final save = find.widgetWithText(FilledButton, '저장');
      expect(
        tester.widget<FilledButton>(save).onPressed == null,
        waiting || broken,
      );
      if (waiting || broken) {
        expect(
          find.text(waiting ? '집 기기를 불러오는 중이에요' : '집 기기를 불러오지 못했어요.'),
          findsOneWidget,
        );
        await tester.tap(save);
        expect(app.step, SetupStep.devices);
      } else {
        expect(find.text('SPIRA가 하지 않는 일'), findsOneWidget);
        expect(find.text('가열 안 맡김'), findsOneWidget);
      }
      if (id.startsWith('setup-19') || id.startsWith('setup-20')) {
        store.failSetupWrite = id.startsWith('setup-20');
        if (!store.failSetupWrite) store.waitForSetupWrite = Completer<void>();
        await tapText(tester, '저장');
        expect(app.step, SetupStep.devices);
        if (store.failSetupWrite) {
          expect(find.text('설정을 저장하지 못했어요. 다시 시도해 주세요.'), findsOneWidget);
          expect(tester.widget<FilledButton>(save).onPressed, isNotNull);
        }
      }
    }
  }
  await _capture(tester, captureKey, id);
  if (waiting) {
    loadingPlan.reply.complete(await TestAppAssets().load(demoHomePlanAsset));
    await tester.pumpAndSettle();
    expect(
      tester
          .widget<FilledButton>(find.widgetWithText(FilledButton, '저장'))
          .onPressed,
      isNotNull,
    );
  }
  if (store.waitForSetupWrite case final wait?) {
    wait.complete();
    await tester.pumpAndSettle();
    expect(app.step, SetupStep.ready);
  }
}

Future<void> _renderException(WidgetTester tester, String id) async {
  final captureKey = GlobalKey();
  if (id.startsWith('exceptions-01')) {
    tester.view.devicePixelRatio = _devicePixelRatio;
    tester.view.physicalSize = _physicalSize;
    addTearDown(tester.view.resetDevicePixelRatio);
    addTearDown(tester.view.resetPhysicalSize);
    await tester.pumpWidget(
      RepaintBoundary(
        key: captureKey,
        child: const MaterialApp(
          debugShowCheckedModeBanner: false,
          home: ConfigurationNotice(),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('서버 주소를 설정해 주세요.'), findsOneWidget);
    await _capture(tester, captureKey, id);
    return;
  }

  final number = int.parse(id.split('-')[1]);
  final peer = _RenderPeer()
    ..requiresToken = number >= 3 && number <= 5
    ..unavailable = number == 6
    ..episodeListError = switch (number) {
      9 => 400,
      21 => 404,
      22 => 405,
      23 => 501,
      _ => null,
    };
  final platform = _RenderPlatform()
    ..issue = switch (number) {
      12 => 'count',
      13 => 'size',
      14 => 'format',
      16 => 'open',
      _ => null,
    };
  final store = _RenderStore()
    ..failSnapshotRead = number == 8
    ..failTokenWrite = number == 5;
  if (number == 2) store.waitForRestore = Completer<void>();
  if (number == 24) {
    final saved = controller(peer, store: store, setup: true);
    await saved.start();
    await saved.startSetup();
    await saved.finishCalendar(connect: false);
    await saved.submitHousehold({'2인'});
    await saved.completeConnection();
    await saved.finishDevices();
    saved.dispose();
  }
  final reply = Completer<http.Response>();
  if ({10, 11, 15, 19, 21, 22, 23}.contains(number)) {
    const episode = 'ep_9031';
    platform.orders.add(
      SharedOrder('f2-exception-order', Peer.initialServerTime, [TestImage()]),
    );
    peer.upload = (_) => switch (number) {
      10 => reply.future,
      11 => Future.value(
        Peer.response({'code': 'internal', 'message': 'offline'}, 503),
      ),
      15 => Future.value(
        Peer.response({
          'code': 'invalid_image',
          'message': 'invalid image',
        }, 422),
      ),
      19 => Future.value(
        Peer.response({'code': 'validation_error', 'message': 'retry'}, 400),
      ),
      _ => Future.value(
        Peer.response({'episode_id': episode, 'status': 'received'}, 202),
      ),
    };
    if (number >= 21) {
      peer.episodes[episode] = fixture('episode.json')..['status'] = 'notified';
      peer.cards = [fixture('card.v1.json')];
    }
  }

  final app = controller(
    peer,
    platform: platform,
    store: store,
    setup: number == 24,
    gallery: () async => switch (number) {
      17 => throw const GalleryException('사진을 1~3장 골라 주세요.'),
      18 => throw const FileSystemException('Test exception'),
      _ => const <GalleryImage>[],
    },
  );
  await _openRenderApp(tester, app, captureKey);
  if (number == 7) {
    peer.unavailable = true;
    await app.sync();
    await tester.pumpAndSettle();
  }
  if (number == 4 || number == 5) {
    await tapText(tester, '서버 연결에 필요한 접속 토큰 입력');
    final field = find.byType(TextField);
    expect(tester.widget<TextField>(field).obscureText, isTrue);
    expect(tester.getSize(field).height, greaterThanOrEqualTo(f2TapSize));
    if (number == 5) {
      await tester.enterText(field, 'test-app-token');
      await tapText(tester, '연결');
    }
  }
  if (number == 17 || number == 18) await tapText(tester, '주문 분석하기');

  final expected = switch (number) {
    2 => '저장된 정보를 불러오는 중이에요',
    3 => '서버 연결에 필요한 접속 토큰 입력',
    4 => '서버 접속 토큰',
    5 => '접속 정보를 저장하지 못했어요.',
    6 => '서버에 연결할 수 없어요.',
    7 => '서버에 연결할 수 없어요. 마지막 확인 01:02',
    8 => '저장된 정보를 불러오지 못했어요.',
    9 => '새로 불러오지 못했어요. 다시 시도해 주세요.',
    10 => '공유한 주문을 보내는 중이에요…',
    11 => '연결되면 공유한 주문을 보낼게요.',
    12 => '주문 화면을 한 번에 1~3장 공유해 주세요.',
    13 => '이미지 한 장은 5MB 이하여야 해요.',
    14 => 'JPG 또는 PNG 주문 화면을 공유해 주세요.',
    15 => '서버가 이미지를 읽을 수 없어요. 새 캡처를 공유해 주세요.',
    16 => '공유한 이미지를 열 수 없어요. 주문 화면을 다시 공유해 주세요.',
    17 => '사진을 1~3장 골라 주세요.',
    18 => '선택한 사진을 열 수 없어요. 다시 골라 주세요.',
    19 => '주문을 보내지 못했어요. 다시 시도해 주세요.',
    21 || 22 || 23 => _birthdaySummary,
    _ => '주문 분석하기',
  };
  expect(find.text(expected), findsOneWidget);
  await _capture(tester, captureKey, id);
  store.waitForRestore?.complete();
  if (number == 10) {
    reply.complete(
      Peer.response({'code': 'invalid_image', 'message': 'test'}, 422),
    );
  }
  await tester.pumpAndSettle();
}

class _RenderPeer extends Peer {
  bool requiresToken = false;

  @override
  Future<http.Response> handle(http.Request request) async {
    if (requiresToken &&
        request.headers['authorization'] != 'Bearer test-app-token') {
      return Peer.response({'code': 'unauthorized', 'message': 'test'}, 401);
    }
    if (request.method == 'POST' && request.url.path == '/v1/households') {
      return Peer.response({
        ...fixture('household.created.json'),
        'hub_api_key': 'EXAMPLE-CONNECTION-CODE',
      }, 201);
    }
    return super.handle(request);
  }
}

class _RenderPlatform extends TestPlatform {
  String? issue;

  @override
  Future<ShareInbox> inbox(String scope) async {
    final pending = await super.inbox(scope);
    return ShareInbox(pending.orders, issue);
  }
}

class _RenderStore extends TestStore {
  Completer<void>? waitForRestore;
  Completer<void>? waitForSetupWrite;
  bool failSnapshotRead = false;
  bool failTokenWrite = false;

  @override
  Future<String?> read(String key) async {
    if (key.startsWith('spira.setup.')) await waitForRestore?.future;
    if (failSnapshotRead && key.startsWith('spira.snapshot.')) {
      throw StateError('Snapshot unavailable');
    }
    return super.read(key);
  }

  @override
  Future<void> write(String key, String value) async {
    if (key.startsWith('spira.setup.')) await waitForSetupWrite?.future;
    if (failTokenWrite && key.startsWith('spira.server-token.')) {
      throw StateError('Token storage unavailable');
    }
    await super.write(key, value);
  }
}

class _DelayedHomePlan extends TestAppAssets {
  final reply = Completer<ByteData>();

  @override
  Future<ByteData> load(String key) =>
      key == demoHomePlanAsset ? reply.future : super.load(key);
}

class _SevenDeviceHomePlan extends TestAppAssets {
  @override
  Future<ByteData> load(String key) async {
    final bytes = await super.load(key);
    if (key != demoHomePlanAsset) return bytes;
    const ids = {
      'styler_01',
      'light_01',
      'display_01',
      'cooktop_01',
      'fridge_01',
      'oven_01',
      'washer_01',
    };
    final plan = jsonDecode(
      utf8.decode(
        bytes.buffer.asUint8List(bytes.offsetInBytes, bytes.lengthInBytes),
      ),
    ) as Map<String, dynamic>;
    final devices = (plan['devices'] as List).cast<Map<String, dynamic>>();
    plan['devices'] = devices
        .where((device) => ids.contains(device['id']))
        .toList();
    return ByteData.sublistView(utf8.encode(jsonEncode(plan)));
  }
}

class _BrokenHomePlan extends TestAppAssets {
  @override
  Future<ByteData> load(String key) => key == demoHomePlanAsset
      ? Future.error(FlutterError('Demo plan unavailable'))
      : super.load(key);
}

Future<void> _openRenderApp(
  WidgetTester tester,
  AppController app,
  GlobalKey captureKey, {
  AssetBundle? assets,
}) => openApp(
  tester,
  app,
  size: _viewport,
  devicePixelRatio: _devicePixelRatio,
  captureKey: captureKey,
  assets: assets,
);

Future<void> _capture(
  WidgetTester tester,
  GlobalKey captureKey,
  String id,
) async {
  expect(tester.getSize(find.byKey(captureKey)), _viewport);
  expect(tester.view.devicePixelRatio, _devicePixelRatio);
  expect(tester.view.physicalSize, _physicalSize);
  expect(tester.takeException(), isNull);
  if (!_writeShots) return;
  await tester.runAsync(() async {
    for (final element in find.byType(Image).evaluate()) {
      await precacheImage(
        (element.widget as Image).image,
        element,
        onError: (error, stack) =>
            Error.throwWithStackTrace(error, stack ?? StackTrace.current),
      );
    }
  });
  await tester.pumpAndSettle();
  final boundary =
      captureKey.currentContext!.findRenderObject()! as RenderRepaintBoundary;
  await tester.runAsync(() async {
    final image = await boundary.toImage(pixelRatio: _devicePixelRatio);
    try {
      expect(image.width, _physicalSize.width);
      expect(image.height, _physicalSize.height);
      final png = (await image.toByteData(format: ui.ImageByteFormat.png))!;
      final folder = Directory('/private/tmp/app-f2-shots')
        ..createSync(recursive: true);
      File('${folder.path}/$id.png').writeAsBytesSync(png.buffer.asUint8List());
    } finally {
      image.dispose();
    }
  });
}
