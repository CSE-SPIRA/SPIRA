// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../app_controller.dart';
import '../contracts.dart' as wire;
import '../f2_tokens.g.dart';
import '../korean_text.dart';
import 'f2_style.dart';
import 'labels.dart';
import 'memory_sheet.dart';
import '../platform/google_calendar.dart';

class PreparationCalendar extends StatefulWidget {
  const PreparationCalendar(this.app, {super.key});

  final AppController app;

  @override
  State<PreparationCalendar> createState() => _PreparationCalendarState();
}

class _PreparationCalendarState extends State<PreparationCalendar> {
  AppController get app => widget.app;
  DateTime get _today => seoulDay(DateTime.now().toIso8601String());
  DateTime? _chosenDay;
  MemoryDate? _memory;

  void _showMonth(DateTime month, int offset) => setState(() {
    _memory = null;
    final next = DateTime.utc(month.year, month.month + offset);
    final today = _today;
    _chosenDay = today.year == next.year && today.month == next.month
        ? today
        : next;
  });

  @override
  Widget build(BuildContext context) {
    final today = _today;
    final calendar = app.displayCalendar;
    final birthday = app.showsSampleCalendar
        ? calendar.events.firstOrNull
        : null;
    final selected =
        _chosenDay ?? (birthday == null ? today : seoulDay(birthday.start));
    final month = DateTime.utc(selected.year, selected.month);
    final firstColumn = month.weekday % 7;
    final days = DateTime.utc(month.year, month.month + 1, 0).day;
    final rows = (firstColumn + days + 6) ~/ 7;
    final events = [
      ...calendar.events,
    ]..sort((a, b) => _eventInstant(a.start).compareTo(_eventInstant(b.start)));
    final dayEvents = <DateTime, List<wire.EventElement>>{};
    for (var number = 1; number <= days; number++) {
      final day = DateTime.utc(month.year, month.month, number);
      final midnight = day.subtract(const Duration(hours: 9));
      final tomorrow = midnight.add(const Duration(days: 1));
      dayEvents[day] = events
          .where(
            (event) =>
                _eventInstant(event.start).isBefore(tomorrow) &&
                _eventInstant(event.end).isAfter(midnight),
          )
          .toList();
    }
    final memories = <DateTime, List<MemoryDate>>{};
    for (final memory in app.memoryDates) {
      final day = seoulDay(memory.startsAt);
      (memories[day] ??= []).add(memory);
    }
    final memory = _memory;
    final dayMemories = memories[selected] ?? const [];
    final opened = memory != null && dayMemories.contains(memory);
    final monthControl = f2ButtonStyle(
      padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 6),
    );
    return RefreshIndicator(
      onRefresh: () => Future.wait([app.resendCalendar(), app.sync()]),
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(20, 10, 20, 20),
        children: [
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: 8,
            children: [
              KoreanText(
                '${month.year}년 ${month.month}월',
                style: f2Text(
                  opened ? F2Tokens.typeTitle : F2Tokens.typeHero,
                  weight: FontWeight.w800,
                  tracking: -.035,
                  numbers: true,
                ),
              ),
              Wrap(
                spacing: 4,
                children: [
                  TextButton(
                    style: monthControl,
                    onPressed: () => setState(() {
                      _chosenDay = today;
                      _memory = null;
                    }),
                    child: const KoreanText('오늘'),
                  ),
                  Tooltip(
                    message: '이전 달',
                    child: TextButton(
                      style: monthControl,
                      onPressed: () => _showMonth(month, -1),
                      child: const Text('‹'),
                    ),
                  ),
                  Tooltip(
                    message: '다음 달',
                    child: TextButton(
                      style: monthControl,
                      onPressed: () => _showMonth(month, 1),
                      child: const Text('›'),
                    ),
                  ),
                ],
              ),
            ],
          ),
          const SizedBox(height: 6),
          if (app.readCalendar != null)
            _GoogleRow(app)
          else if (app.showsSampleCalendar)
            KoreanText(
              '예시 일정',
              style: f2Text(F2Tokens.typeSupport, color: F2Tokens.muted),
            ),
          const SizedBox(height: 10),
          LayoutBuilder(
            builder: (context, constraints) {
              const minWidth = 7 * f2TapSize + 6 * 3;
              final grid = Column(
                spacing: 3,
                children: [
                  Row(
                    spacing: 3,
                    children: [
                      for (final name in ['일', '월', '화', '수', '목', '금', '토'])
                        Expanded(
                          child: Padding(
                            padding: const EdgeInsets.only(bottom: 6),
                            child: KoreanText(
                              name,
                              textAlign: TextAlign.center,
                              style: f2Text(
                                F2Tokens.typeAside,
                                color: F2Tokens.muted,
                                weight: FontWeight.w700,
                              ),
                            ),
                          ),
                        ),
                    ],
                  ),
                  for (var row = 0; row < rows; row++)
                    Row(
                      spacing: 3,
                      children: [
                        for (var col = 0; col < 7; col++)
                          Expanded(
                            child: _gridCell(
                              row * 7 + col - firstColumn + 1,
                              days,
                              today,
                              selected,
                              dayEvents,
                              memories,
                            ),
                          ),
                      ],
                    ),
                ],
              );
              return constraints.maxWidth >= minWidth
                  ? grid
                  : SingleChildScrollView(
                      scrollDirection: Axis.horizontal,
                      child: SizedBox(width: minWidth, child: grid),
                    );
            },
          ),
          const SizedBox(height: 14),
          _DayAgenda(
            day: selected,
            events: dayEvents[selected] ?? const [],
            memories: dayMemories,
            compact: opened,
            onMemory: (entry) => setState(() {
              _memory = _memory == entry ? null : entry;
            }),
          ),
          if (app.calendarError case final error?) ...[
            const SizedBox(height: 14),
            F2Notice(error, error: true),
          ],
          if (opened) ...[
            const SizedBox(height: 14),
            MemoryDetailSheet(
              app,
              memory,
              key: ValueKey(memory.episodeId),
              embedded: true,
            ),
          ],
        ],
      ),
    );
  }

  Widget _gridCell(
    int number,
    int days,
    DateTime today,
    DateTime selected,
    Map<DateTime, List<wire.EventElement>> events,
    Map<DateTime, List<MemoryDate>> memories,
  ) {
    if (number < 1 || number > days) return const SizedBox.shrink();
    final day = DateTime.utc(selected.year, selected.month, number);
    return _MonthDay(
      key: ValueKey(day.toIso8601String().substring(0, 10)),
      day: day,
      today: day == today,
      selected: day == selected,
      events: events[day] ?? const [],
      memories: memories[day] ?? const [],
      onTap: () => setState(() {
        _chosenDay = day;
        _memory = null;
      }),
    );
  }
}

String _eventTitle(wire.EventElement event) =>
    event.title.isEmpty ? '일정' : event.title;

String _eventLabel(wire.EventElement event) =>
    '${_eventTitle(event)} ${_eventTime(event)}';

final _dateOnly = RegExp(r'^\d{4}-\d{2}-\d{2}$');

DateTime _eventInstant(String value) => DateTime.parse(
  _dateOnly.hasMatch(value) ? '${value}T00:00:00+09:00' : value,
);

String _eventTime(wire.EventElement event) {
  final allDay = switch (event) {
    GoogleCalendarEvent(:final allDay) => allDay,
    _ => _dateOnly.hasMatch(event.start) && _dateOnly.hasMatch(event.end),
  };
  if (allDay) return '종일';
  return '${seoulClock(event.start)}~${seoulClock(event.end)}';
}

class _MonthDay extends StatelessWidget {
  const _MonthDay({
    super.key,
    required this.day,
    required this.today,
    required this.selected,
    required this.events,
    required this.memories,
    required this.onTap,
  });

  final DateTime day;
  final bool today;
  final bool selected;
  final List<wire.EventElement> events;
  final List<MemoryDate> memories;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final ink = selected ? F2Tokens.paper : F2Tokens.ink;
    final date = '${day.month}월 ${day.day}일';
    return Semantics(
      selected: selected,
      button: true,
      label: [
        if (today) '오늘',
        date,
        if (events.firstOrNull case final event?) _eventLabel(event),
        if (events.length > 1) '일정 ${events.length - 1}개 더',
        if (memories.isNotEmpty) '준비 기억 ${memories.length}개',
      ].join(' · '),
      child: Material(
        color: selected ? F2Tokens.ink : Colors.transparent,
        borderRadius: f2Tile,
        child: InkWell(
          borderRadius: f2Tile,
          onTap: onTap,
          child: Container(
            constraints: const BoxConstraints(minHeight: 52),
            padding: const EdgeInsets.fromLTRB(3, 5, 3, 4),
            child: Column(
              spacing: 2,
              children: [
                Container(
                  key: today ? const ValueKey('calendar-today') : null,
                  decoration: today
                      ? BoxDecoration(
                          border: Border(
                            bottom: BorderSide(color: ink, width: 2),
                          ),
                        )
                      : null,
                  padding: today ? const EdgeInsets.only(bottom: 1) : null,
                  child: KoreanText(
                    '${day.day}',
                    style: f2Text(
                      F2Tokens.typeSupport,
                      color: ink,
                      weight: today ? FontWeight.w800 : FontWeight.w700,
                      height: 1.2,
                      numbers: true,
                    ),
                  ),
                ),
                if (events.firstOrNull case final event?)
                  Tooltip(
                    message: _eventLabel(event),
                    excludeFromSemantics: true,
                    child: _CalendarDot(
                      key: ValueKey('event-${event.id}'),
                      color: ink,
                    ),
                  ),
                if (memories.isNotEmpty)
                  Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    spacing: 2,
                    children: [
                      for (final memory in memories.take(3))
                        _CalendarDot(
                          key: ValueKey('memory-dot-${memory.episodeId}'),
                          color: ink,
                        ),
                    ],
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _CalendarDot extends StatelessWidget {
  const _CalendarDot({super.key, required this.color});

  final Color color;

  @override
  Widget build(BuildContext context) => Container(
    width: 6,
    height: 6,
    decoration: BoxDecoration(shape: BoxShape.circle, color: color),
  );
}

class _DayAgenda extends StatelessWidget {
  const _DayAgenda({
    required this.day,
    required this.events,
    required this.memories,
    required this.compact,
    required this.onMemory,
  });

  final DateTime day;
  final List<wire.EventElement> events;
  final List<MemoryDate> memories;
  final bool compact;
  final ValueChanged<MemoryDate> onMemory;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.only(top: 14),
    decoration: const BoxDecoration(
      border: Border(top: BorderSide(color: F2Tokens.line)),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 8,
      children: [
        KoreanText(
          '${day.month}월 ${day.day}일',
          style: f2Text(
            compact ? F2Tokens.typeBody : F2Tokens.typeTitle,
            weight: FontWeight.w800,
          ),
        ),
        if (events.isEmpty && memories.isEmpty)
          KoreanText('이날의 일정과 기억이 없어요.', style: f2Text(F2Tokens.typeSupport)),
        for (final event in events)
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: const BoxDecoration(
              color: F2Tokens.surface,
              borderRadius: f2Tile,
            ),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              crossAxisAlignment: CrossAxisAlignment.baseline,
              textBaseline: TextBaseline.alphabetic,
              spacing: 8,
              children: [
                Flexible(
                  child: KoreanText(
                    _eventTitle(event),
                    style: f2Text(F2Tokens.typeBody, weight: FontWeight.w700),
                  ),
                ),
                KoreanText(
                  _eventTime(event),
                  style: f2Text(
                    F2Tokens.typeSupport,
                    color: F2Tokens.muted,
                    numbers: true,
                  ),
                ),
              ],
            ),
          ),
        for (final memory in memories)
          TextButton(
            key: ValueKey('calendar-memory-${memory.episodeId}'),
            style: f2ButtonStyle(
              background: F2Tokens.raised,
              shape: const RoundedRectangleBorder(borderRadius: f2Tile),
              side: const BorderSide(color: F2Tokens.ink, width: 1.5),
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
            ).copyWith(alignment: Alignment.centerLeft),
            onPressed: () => onMemory(memory),
            child: const KoreanText('준비 기억'),
          ),
      ],
    ),
  );
}

class MemoryDetailSheet extends StatefulWidget {
  const MemoryDetailSheet(
    this.app,
    this.memory, {
    super.key,
    this.embedded = false,
  });

  final AppController app;
  final MemoryDate memory;
  final bool embedded;

  @override
  State<MemoryDetailSheet> createState() => _MemoryDetailSheetState();
}

class _MemoryDetailSheetState extends State<MemoryDetailSheet> {
  late var _read = widget.app.readMemory(widget.memory.episodeId);

  @override
  Widget build(BuildContext context) {
    final content = FutureBuilder(
      future: _read,
      builder: (context, snapshot) => switch (snapshot) {
        AsyncSnapshot(:final data?) => MemorySheet(
          rationale: data.rationale,
          episode: data.episode,
          startsAt: widget.app.memoryStart(
            data.episode.episodeId,
            data.cardIds,
          ),
          cardIds: data.cardIds,
        ),
        AsyncSnapshot(hasError: true, connectionState: ConnectionState.done) =>
          _MemoryReadStatus(
            '기억을 불러오지 못했어요.',
            onRetry: () => setState(() {
              _read = widget.app.readMemory(widget.memory.episodeId);
            }),
          ),
        _ => const _MemoryReadStatus('기억을 불러오는 중이에요'),
      },
    );
    if (widget.embedded) return content;
    return SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
        child: content,
      ),
    );
  }
}

class _MemoryReadStatus extends StatelessWidget {
  const _MemoryReadStatus(this.message, {this.onRetry});

  final String message;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) => MemoryPanel(
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 16,
      children: [
        KoreanText(
          '준비 기억',
          style: f2Text(
            F2Tokens.typeHero,
            weight: FontWeight.w800,
            height: 1.16,
            tracking: -.04,
          ),
        ),
        F2Notice(
          message,
          error: onRetry != null,
          action: onRetry == null
              ? null
              : Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton(
                    style: f2ButtonStyle(
                      shape: const RoundedRectangleBorder(borderRadius: f2Tile),
                      side: const BorderSide(color: F2Tokens.lineStrong),
                      padding: const EdgeInsets.symmetric(
                        horizontal: 14,
                        vertical: 8,
                      ),
                    ),
                    onPressed: onRetry,
                    child: const KoreanText('다시 시도'),
                  ),
                ),
        ),
      ],
    ),
  );
}

/// Which events Calendar shows, and the Google connection where the phone can
/// read Google Calendar.
class _GoogleRow extends StatelessWidget {
  const _GoogleRow(this.app);

  final AppController app;

  @override
  Widget build(BuildContext context) {
    final muted = f2Text(F2Tokens.typeSupport, color: F2Tokens.muted);
    final connected = app.calendarConnected;
    return Row(
      key: const ValueKey('calendar-google'),
      children: [
        Expanded(
          child: Wrap(
            spacing: 6,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              if (app.showsSampleCalendar) ...[
                KoreanText('예시 일정', style: muted),
                ExcludeSemantics(child: Text('·', style: muted)),
              ],
              KoreanText(
                connected ? 'Google 캘린더 연결됨' : 'Google 연결 안 됨',
                style: muted,
              ),
            ],
          ),
        ),
        TextButton(
          style: f2ButtonStyle(
            side: const BorderSide(color: F2Tokens.lineStrong),
          ),
          onPressed: app.busy
              ? null
              : connected
              ? app.disconnectGoogle
              : app.connectGoogle,
          child: KoreanText(connected ? 'Google 연결 해제' : 'Google 연결'),
        ),
      ],
    );
  }
}
