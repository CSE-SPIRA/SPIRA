import 'dart:io';
import 'dart:ui' as ui;

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:spira_app/api/app_api.dart';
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
        controller,
        fixture,
        lines,
        openApp,
        phase,
        stopButton,
        tapTab,
        tapText;

const _viewport = Size(400, 900);
const _writeShots = bool.fromEnvironment('SPIRA_WRITE_F2_SHOTS');
const _cardStates = [
  'card-01-ready',
  'card-05-running',
  'card-07-partial',
  'card-08-failed',
  'card-12-off',
  'card-21-running-pending',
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
  'home-06-delegation',
  'home-07-inventory-error',
];

const _memoryStates = [
  'memory-01-match',
  'memory-02-stopped',
  'memory-05-ack',
  'calendar-03-memory-dot',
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
      if (id == 'card-07-partial') {
        line['state'] = 'partial';
        summary['done'] = 1;
      }
      if (id == 'card-12-off') {
        line['state'] = 'off';
        line['checked'] = false;
        summary['total'] = 3;
      }
      if (id == 'card-23-wait-guest-arrived') {
        summary['waiting_for'] = 'guest_arrived';
      }
      peer.cards = [data];

      final app = controller(peer, platform: platform);
      final captureKey = GlobalKey();
      await openApp(tester, app, size: _viewport, captureKey: captureKey);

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
      if (id == 'card-07-partial') {
        final fill = find.byWidgetPredicate(
          (widget) =>
              widget is FractionallySizedBox && widget.widthFactor == .25,
        );
        expect(fill, findsOneWidget);
      }
      if (failed) {
        final result = find.text('집이 0가지를\n해 뒀어요');
        expect(tester.getSize(result).height, greaterThan(64));
      }
      if (id == 'card-23-wait-guest-arrived') {
        expect(find.text('손님 도착을 기다리는 중'), findsOneWidget);
      }

      await _capture(tester, captureKey, id);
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
      await openApp(tester, app, size: _viewport, captureKey: captureKey);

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
        peer.cards = [fixture('card.v1.json')];
      }
      final error = id == 'home-07-inventory-error';
      final app = controller(peer)
        ..householdTypes.addAll(['3~4인', '부부·커플', '영유아 자녀', '맞벌이']);
      final captureKey = GlobalKey();
      await openApp(
        tester,
        app,
        size: _viewport,
        captureKey: captureKey,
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
        expect(find.text('가열 안 맡김'), findsOneWidget);
        expect(find.text('시작 안 맡김'), findsNWidgets(5));
      }
      if (id == 'home-03-with-line') {
        final controls = find.widgetWithText(TextButton, '이 준비 끄기');
        expect(controls, findsNWidgets(4));
        expect(find.text('대상 기기 인덕션·전기포트'), findsOneWidget);
        expect(
          tester.getSize(controls.first).height,
          greaterThanOrEqualTo(f2TapSize),
        );
        expect(find.text('대상 기기 TV·조명'), findsOneWidget);
        await Scrollable.ensureVisible(
          tester.element(controls.first),
          alignment: .42,
        );
        await tester.pumpAndSettle();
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
      await openApp(tester, app, size: _viewport, captureKey: captureKey);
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

class _BrokenHomePlan extends TestAppAssets {
  @override
  Future<ByteData> load(String key) => key == demoHomePlanAsset
      ? Future.error(FlutterError('Demo plan unavailable'))
      : super.load(key);
}

Future<void> _capture(
  WidgetTester tester,
  GlobalKey captureKey,
  String id,
) async {
  expect(tester.getSize(find.byKey(captureKey)), _viewport);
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
    final image = await boundary.toImage();
    try {
      final png = (await image.toByteData(format: ui.ImageByteFormat.png))!;
      final folder = Directory('/private/tmp/app-f2-shots')
        ..createSync(recursive: true);
      File('${folder.path}/$id.png').writeAsBytesSync(png.buffer.asUint8List());
    } finally {
      image.dispose();
    }
  });
}
