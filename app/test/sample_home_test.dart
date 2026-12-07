import 'dart:convert';
import 'dart:io';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:spira_app/features/house_plan.dart';
import 'package:yaml/yaml.dart';

import '../scripts/build_demo_home_plan.dart' show generateDemoHomePlan;

void main() {
  test('the plan asset mirrors the Server demo home', () {
    final asset = File(demoHomePlanAsset).readAsStringSync();
    expect(
      asset,
      generateDemoHomePlan(),
      reason: 'Regenerate with dart run scripts/build_demo_home_plan.dart',
    );
    final plan = jsonDecode(asset) as Map<String, dynamic>;
    final home = loadYaml(
      File('../server/dev/home.demo.yaml').readAsStringSync(),
    ) as YamlMap;
    expect(plan['household_types'], home['household_types']);
  });

  test('the sample home mirrors the Hub installation inventory', () {
    final installation = jsonDecode(
      File('../hub/installation.example.json').readAsStringSync(),
    ) as Map<String, dynamic>;
    final inventory = installation['devices'] as Map<String, dynamic>;
    final devices = (inventory['devices'] as List<dynamic>)
        .cast<Map<String, dynamic>>();
    final bundled = jsonDecode(
      File('assets/sample-home.json').readAsStringSync(),
    );
    expect(bundled, [
      for (final device in devices)
        {
          for (final field in ['id', 'type', 'room', 'label'])
            if (device.containsKey(field)) field: device[field],
        },
    ]);
  });

  testWidgets(
    'F2 lists the bundled demo devices in vertically stacked room groups',
    (tester) async {
      final plan = (await tester.runAsync(() => readDemoHomePlan(rootBundle)))!;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Center(
              child: SingleChildScrollView(
                child: SizedBox(
                  width: 360,
                  child: HousePlan(
                    targets: const {'washer_01'},
                    outlined: false,
                    inventory: plan.rooms,
                  ),
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      Finder room(String name, {bool lit = false}) => find.byKey(
        ValueKey<(String, String?, bool)>(('plan-room', name, lit)),
      );
      final entrance = tester.getRect(room('현관'));
      final living = tester.getRect(room('거실'));
      final kitchen = tester.getRect(room('주방'));
      final utilityRoom = room('다용도실', lit: true);
      final utility = tester.getRect(utilityRoom);
      expect(living.top - entrance.bottom, 8);
      expect(kitchen.top - living.bottom, 8);
      expect(utility.top - kitchen.bottom, 8);
      expect(living.left, entrance.left);
      expect(kitchen.width, entrance.width);
      expect(utility.right, living.right);
      expect(living.height, greaterThan(entrance.height));
      expect(kitchen.height, greaterThan(utility.height));
      expect(
        find.descendant(
          of: room('현관'),
          matching: find.byKey(
            const ValueKey(('plan-device', 'styler_01', false)),
          ),
        ),
        findsOneWidget,
      );
      expect(
        find.descendant(
          of: utilityRoom,
          matching: find.byKey(
            const ValueKey(('plan-device', 'washer_01', true)),
          ),
        ),
        findsOneWidget,
      );
      final boiler = find.descendant(
        of: utilityRoom,
        matching: find.byKey(
          const ValueKey(('plan-device', 'boiler_01', false)),
        ),
      );
      expect(
        find.descendant(of: boiler, matching: find.text('보일러')),
        findsOneWidget,
      );
      expect(
        find.descendant(
          of: boiler,
          matching: find.byIcon(Icons.local_fire_department),
        ),
        findsOneWidget,
      );
      expect(
        find.descendant(of: room('거실'), matching: find.text('거실 멀티탭')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: room('주방'), matching: find.text('커피머신')),
        findsOneWidget,
      );
      expect(
        find.descendant(
          of: utilityRoom,
          matching: find.byWidgetPredicate(
            (widget) => widget is PlanArt && widget.name == 'room-utility',
          ),
        ),
        findsOneWidget,
      );
    },
  );
}
