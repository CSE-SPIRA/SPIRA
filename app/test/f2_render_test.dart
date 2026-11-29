import 'dart:io';
import 'dart:ui' as ui;

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:spira_app/api/app_api.dart';
import 'package:spira_app/features/f2_style.dart';
import 'package:spira_app/features/preparation_line.dart';

import 'contract_flow_test.dart'
    show
        Peer,
        TestImage,
        TestPlatform,
        controller,
        fixture,
        lines,
        openApp,
        phase,
        stopButton;

const _viewport = Size(400, 900);
const _writeShots = bool.fromEnvironment('SPIRA_WRITE_F2_SHOTS');
const _stateIds = [
  'card-01-ready',
  'card-05-running',
  'card-07-partial',
  'card-08-failed',
  'card-12-off',
  'card-21-running-pending',
  'card-23-wait-guest-arrived',
  'card-32-stop-pending',
];

void main() {
  setUpAll(() async {
    final font = FontLoader(f2Font);
    for (final weight in ['Regular', 'Medium', 'Bold', 'Black']) {
      font.addFont(
        rootBundle.load('packages/spira_fonts/NotoSansKR-$weight.otf'),
      );
    }
    await font.load();
  });

  for (final id in _stateIds) {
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

      final caption = find.text('주문 9개 케이크 토퍼, 고깔모자, 풍선 외 6개');
      expect(caption, findsOneWidget);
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
      if (id == 'card-23-wait-guest-arrived') {
        expect(find.text('손님 도착을 기다리는 중'), findsOneWidget);
      }

      if (_writeShots) {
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
            captureKey.currentContext!.findRenderObject()!
                as RenderRepaintBoundary;
        await tester.runAsync(() async {
          final image = await boundary.toImage();
          try {
            final png = (await image.toByteData(
              format: ui.ImageByteFormat.png,
            ))!;
            final folder = Directory('/private/tmp/app-f2-shots')
              ..createSync(recursive: true);
            File('${folder.path}/$id.png')
                .writeAsBytesSync(png.buffer.asUint8List());
          } finally {
            image.dispose();
          }
        });
      }
      expect(tester.takeException(), isNull);
    });
  }
}
