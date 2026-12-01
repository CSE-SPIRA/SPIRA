import 'dart:convert';
import 'dart:io';

import 'package:yaml/yaml.dart';

const demoHomePlanAsset = 'assets/demo-home-plan.json';

String generateDemoHomePlan() {
  final source = File('../server/dev/home.demo.yaml').readAsStringSync();
  final home = loadYaml(source) as YamlMap;
  final devices = (home['extra_devices'] as YamlList).cast<YamlMap>();
  final plan = {
    'household_types': (home['household_types'] as YamlList).cast<String>(),
    'devices': [
      for (final device in devices)
        {
          'id': device['id'] as String,
          'type': device['type'] as String,
          'label': device['label'] as String?,
          'room': device['room'] as String?,
          'never': (device['never'] as YamlList).cast<String>().toList(),
        },
    ],
    // Relative times ('+2d 14:00') as the Server seeds them; the App resolves them on Server time.
    'calendar': [
      for (final event in (home['calendar'] as YamlList).cast<YamlMap>())
        {
          'id': event['id'].toString(),
          'title': event['title'] as String,
          'start': event['start'] as String,
          'end': event['end'] as String,
        },
    ],
  };
  const encoder = JsonEncoder.withIndent('  ');
  return '${encoder.convert(plan)}\n';
}

void main() =>
    File(demoHomePlanAsset).writeAsStringSync(generateDemoHomePlan());
