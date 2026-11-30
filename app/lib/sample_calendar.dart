import 'dart:convert';

import 'contracts.dart' as wire;

const _seoulOffset = Duration(hours: 9);

/// How far ahead the Server takes events (contracts: now .. +14 days).
const calendarWindow = Duration(days: 14);

// The fixture and browser preview use the h_042 replay's Saturday.
final sampleCalendar = wire.Calendar(
  events: [
    wire.CalendarEvent(
      id: 'c1',
      title: '생일 파티',
      start: '2026-10-17T14:00:00+09:00',
      end: '2026-10-17T18:00:00+09:00',
    ),
    wire.CalendarEvent(
      id: 'c4',
      title: '예방접종',
      start: '2026-10-20T09:30:00+09:00',
      end: '2026-10-20T10:00:00+09:00',
    ),
    wire.CalendarEvent(
      id: 'c2',
      title: '가족 저녁',
      start: '2026-10-23T19:00:00+09:00',
      end: '2026-10-23T21:00:00+09:00',
    ),
  ],
);

/// The demo home's calendar from the bundled plan (server/dev/home.demo.yaml), resolved like the Server's seed:
/// '+2d 14:00' is 14:00 in Seoul two days after [now]'s Seoul date. An ISO time is kept.
List<wire.CalendarEvent> demoHomeCalendar(String planJson, DateTime now) {
  final plan = jsonDecode(planJson) as Map<String, dynamic>;
  return [
    for (final row
        in (plan['calendar'] as List<dynamic>? ?? const [])
            .cast<Map<String, dynamic>>())
      wire.CalendarEvent(
        id: row['id'] as String,
        title: row['title'] as String,
        start: resolveHomeTime(row['start'] as String, now),
        end: resolveHomeTime(row['end'] as String, now),
      ),
  ];
}

final _relative = RegExp(r'^\+(\d+)d (\d{1,2}):(\d{2})$');

String resolveHomeTime(String value, DateTime now) {
  final match = _relative.firstMatch(value.trim());
  if (match == null) return seoulIso(DateTime.parse(value));
  final seoul = now.toUtc().add(_seoulOffset);
  final day = DateTime.utc(
    seoul.year,
    seoul.month,
    seoul.day,
  ).add(Duration(days: int.parse(match.group(1)!)));
  return seoulIso(
    DateTime.utc(
      day.year,
      day.month,
      day.day,
      int.parse(match.group(2)!),
      int.parse(match.group(3)!),
    ).subtract(_seoulOffset),
  );
}

/// ISO 8601 in Seoul with whole seconds, as the contracts expect.
String seoulIso(DateTime time) {
  final seoul = time.toUtc().add(_seoulOffset);
  String two(int value) => value.toString().padLeft(2, '0');
  return '${seoul.year}-${two(seoul.month)}-${two(seoul.day)}'
      'T${two(seoul.hour)}:${two(seoul.minute)}:${two(seoul.second)}+09:00';
}

/// Events the Server takes now: not ended yet and starting within [calendarWindow].
List<wire.CalendarEvent> calendarToSend(
  List<wire.CalendarEvent> events,
  DateTime now,
) => [
  for (final event in events)
    if (DateTime.parse(event.end).isAfter(now) &&
        DateTime.parse(event.start).isBefore(now.add(calendarWindow)))
      event,
];

/// Whether the Server holds exactly these events (ids and instants; titles are not stored there).
bool sameCalendar(
  List<wire.CalendarStateEvent> stored,
  List<wire.CalendarEvent> sent,
) {
  String key(String id, String start, String end) =>
      '$id|${DateTime.parse(start).toUtc()}|${DateTime.parse(end).toUtc()}';
  return {for (final e in stored) key(e.id, e.start, e.end)}
          .difference({for (final e in sent) key(e.id, e.start, e.end)})
          .isEmpty &&
      stored.length == sent.length &&
      {for (final e in sent) key(e.id, e.start, e.end)}.length == sent.length;
}
