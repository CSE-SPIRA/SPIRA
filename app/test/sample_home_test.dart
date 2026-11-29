import 'dart:convert';
import 'dart:io';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:spira_app/features/house_plan.dart' show HousePlan;
import 'package:yaml/yaml.dart';

import '../scripts/build_demo_home_plan.dart';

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

  testWidgets('F2 weights four rooms across two rows', (tester) async {
    await tester.pumpWidget(
      DefaultAssetBundle(
        bundle: _FourRoomBundle(),
        child: const MaterialApp(
          home: Scaffold(
            body: Center(
              child: SizedBox(
                width: 360,
                child: HousePlan(targets: {'washer'}, outlined: false),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    Rect room(String name, {bool lit = false}) => tester.getRect(
      find.byKey(ValueKey<(String, String?, bool)>(('plan-room', name, lit))),
    );
    final entrance = room('현관');
    final living = room('거실');
    final kitchen = room('주방');
    final utility = room('다용도실', lit: true);
    expect(entrance.top, living.top);
    expect(kitchen.top, utility.top);
    expect(kitchen.top - entrance.bottom, 6);
    expect(entrance.left, kitchen.left);
    expect(living.right, utility.right);
    expect(living.width, greaterThan(entrance.width));
    expect(
      find.byKey(const ValueKey(('plan-device', 'washer', true))),
      findsOneWidget,
    );
  });
}

class _FourRoomBundle extends CachingAssetBundle {
  @override
  Future<ByteData> load(String key) async {
    if (key != demoHomePlanAsset) return rootBundle.load(key);
    return ByteData.sublistView(
      utf8.encode('''
{
  "household_types": [],
  "devices": [
    {"id": "entrance-light", "type": "light", "room": "현관"},
    {"id": "cleaner", "type": "cleaner", "room": "거실"},
    {"id": "display", "type": "display", "room": "거실"},
    {"id": "living-light", "type": "light", "room": "거실"},
    {"id": "oven", "type": "oven", "room": "주방"},
    {"id": "washer", "type": "washer", "room": "다용도실"}
  ]
}
'''),
    );
  }
}
