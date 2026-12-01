// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../app_controller.dart';
import '../contracts.dart' as wire;
import '../f2_tokens.g.dart';
import '../korean_text.dart';
import 'f2_style.dart';
import 'labels.dart';

/// The calendar event a card prepares for: S3's `calendar_event_id` for the card, found in the phone's calendar
/// (the title stays on the phone). Without that event on the phone, the Server's day and time only.
typedef CardEvent = ({String when, String? title});

CardEvent? cardEvent(AppController app, String episodeId, String cardId) {
  final rationale = app.rationaleFor(episodeId);
  if (rationale == null) return null;
  String? id;
  for (final intent in rationale.intents) {
    if (intent.cardId == cardId) {
      id = intent.calendarEventId;
      break;
    }
  }
  if (id == null) return null;
  for (final event in app.displayCalendar.events) {
    if (event.id != id) continue;
    final dateOnly = RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(event.start);
    final (day, time) = seoulDateAndTime(
      dateOnly ? '${event.start}T00:00:00+09:00' : event.start,
    );
    return (
      when: dateOnly ? '$day ${time.substring(0, 3)}' : '$day $time',
      title: event.title.trim().isEmpty ? null : event.title.trim(),
    );
  }
  for (final entry in rationale.evidence.calendar) {
    if (entry.id == id) {
      return (when: '${entry.day} ${entry.start}', title: null);
    }
  }
  return null;
}

/// One small line above the card's intent: date, time and the event's title.
class CardEventLine extends StatelessWidget {
  const CardEventLine(this.event, {super.key});

  final CardEvent event;

  @override
  Widget build(BuildContext context) => Row(
    key: const ValueKey('card-event'),
    spacing: 6,
    children: [
      const Icon(Icons.event_outlined, size: 16, color: F2Tokens.now),
      Expanded(
        child: KoreanText(
          event.title == null
              ? '${event.when} 일정'
              : '${event.when} · ${event.title}',
          style: f2Text(
            F2Tokens.typeSupport,
            color: F2Tokens.inkSoft,
            weight: FontWeight.w700,
            numbers: true,
          ),
        ),
      ),
    ],
  );
}

/// The lines of the house's latest step, as the presenter page steps through them: among lines that started,
/// those with the latest moment (their scheduled time, else their first execution). A running line from an
/// earlier step keeps its state but not the colour; a line that finished at once still gets it.
Set<String> currentTasks(AppController app, wire.Card card) {
  const started = {
    wire.LineState.RUNNING,
    wire.LineState.DONE,
    wire.LineState.PARTIAL,
    wire.LineState.FAILED,
    wire.LineState.UNKNOWN,
    wire.LineState.USER_CHANGED,
  };
  final firstRun = <String, DateTime>{};
  for (final execution
      in app.rationaleFor(card.episodeId)?.executions ??
          const <wire.Execution>[]) {
    final at = DateTime.tryParse(execution.at);
    if (at == null) continue;
    final seen = firstRun[execution.taskId];
    if (seen == null || at.isBefore(seen)) firstRun[execution.taskId] = at;
  }
  DateTime? latest;
  final current = <String>{};
  final runningUntimed = <String>{};
  for (final line in card.lines) {
    if (!started.contains(line.state)) continue;
    final moment = switch (line.when?.time) {
      final time? => DateTime.tryParse(time),
      null => firstRun[line.taskId],
    };
    if (moment == null) {
      if (line.state == wire.LineState.RUNNING) {
        runningUntimed.add(line.taskId);
      }
      continue;
    }
    if (latest == null || moment.isAfter(latest)) {
      latest = moment;
      current
        ..clear()
        ..add(line.taskId);
    } else if (moment.isAtSameMomentAs(latest)) {
      current.add(line.taskId);
    }
  }
  return {...current, ...runningUntimed};
}
