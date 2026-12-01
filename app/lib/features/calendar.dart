// ignore: deprecated_member_use
import 'package:flutter/cupertino.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../app_controller.dart';
import '../contracts.dart' as wire;
import '../f2_tokens.g.dart';
import '../korean_text.dart';
import 'card_event.dart';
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
  // Against a Server, today follows Server time (the demo story clock moves it).
  DateTime get _today => seoulDay(
    ((widget.app.ownsCalendar ? widget.app.serverNow : null) ?? DateTime.now())
        .toIso8601String(),
  );
  DateTime? _chosenDay;
  DateTime? _closedDay;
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
    final dayEvents = <DateTime, List<wire.CalendarEvent>>{};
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
    final dayMemories = (memories[selected] ?? <MemoryDate>[])
      ..sort((a, b) => b.startsAt.compareTo(a.startsAt));
    for (final entry in dayMemories) {
      app.preloadMemory(entry.episodeId);
    }
    // A day with one memory opens it at once; tapping its row closes it.
    final memory =
        _memory ??
        (dayMemories.length == 1 && _closedDay != selected
            ? dayMemories.single
            : null);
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
            open: opened ? memory : null,
            app: app,
            onMemory: (entry) => setState(() {
              if (memory == entry) {
                _memory = null;
                _closedDay = selected;
              } else {
                _memory = entry;
              }
            }),
            onAdd: app.ownsCalendar
                ? () => showEventEditor(context, app, day: selected)
                : null,
            onEdit: app.ownsCalendar
                ? (event) =>
                      showEventEditor(context, app, day: selected, event: event)
                : null,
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
    Map<DateTime, List<wire.CalendarEvent>> events,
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

String _eventTitle(wire.CalendarEvent event) =>
    event.title.isEmpty ? '일정' : event.title;

String _eventLabel(wire.CalendarEvent event) =>
    '${_eventTitle(event)} ${_eventTime(event)}';

final _dateOnly = RegExp(r'^\d{4}-\d{2}-\d{2}$');

DateTime _eventInstant(String value) => DateTime.parse(
  _dateOnly.hasMatch(value) ? '${value}T00:00:00+09:00' : value,
);

String _eventTime(wire.CalendarEvent event) {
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
  final List<wire.CalendarEvent> events;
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
            constraints: const BoxConstraints(minHeight: 70),
            padding: const EdgeInsets.fromLTRB(2, 5, 2, 4),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              spacing: 2,
              children: [
                FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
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
                        padding: today
                            ? const EdgeInsets.only(bottom: 1)
                            : null,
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
                      // A memory of this home: a small mark beside the date, apart from the event labels.
                      for (final memory in memories.take(2))
                        Icon(
                          Icons.bookmark,
                          key: ValueKey('memory-dot-${memory.episodeId}'),
                          size: 11,
                          color: selected ? F2Tokens.nowSoft : F2Tokens.now,
                        ),
                    ],
                  ),
                ),
                for (final event in events.take(2))
                  Tooltip(
                    message: _eventLabel(event),
                    excludeFromSemantics: true,
                    child: _EventLabel(
                      key: ValueKey('event-${event.id}'),
                      title: _eventTitle(event),
                      selected: selected,
                      span: _spanOn(event, day),
                    ),
                  ),
                if (events.length > 2)
                  ExcludeSemantics(
                    child: KoreanText(
                      '+${events.length - 2}',
                      textAlign: TextAlign.center,
                      style: f2Text(
                        F2Tokens.typeAside,
                        color: selected ? F2Tokens.paper : F2Tokens.muted,
                        weight: FontWeight.w700,
                        height: 1.1,
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// How an event that runs over several days sits on one day of the grid.
typedef _Span = ({bool left, bool right, bool title});

_Span? _spanOn(wire.CalendarEvent event, DateTime day) {
  final midnight = day.subtract(_seoul);
  final tomorrow = midnight.add(const Duration(days: 1));
  final before = _eventInstant(event.start).isBefore(midnight);
  final after = _eventInstant(event.end).isAfter(tomorrow);
  if (!before && !after) return null;
  final lastDay = DateTime.utc(day.year, day.month + 1, 0).day;
  final weekStart = day.weekday == DateTime.sunday || day.day == 1;
  final weekEnd = day.weekday == DateTime.saturday || day.day == lastDay;
  return (
    left: before && !weekStart,
    right: after && !weekEnd,
    // The title once per stretch: its first day, or the first day of a new week row.
    title: !before || weekStart,
  );
}

/// An event on the month grid: its title on a small label, cut to the cell.
/// An event over several days joins its labels into one bar across the cells (and the 3 px gaps).
class _EventLabel extends StatelessWidget {
  const _EventLabel({
    super.key,
    required this.title,
    required this.selected,
    this.span,
  });

  final String title;
  final bool selected;
  final _Span? span;

  // Cell padding (2) plus half the 3 px gap between cells.
  static const _bleed = 3.5;

  @override
  Widget build(BuildContext context) {
    final span = this.span;
    // A bar keeps its unselected colours on every day so it reads as one piece.
    final onInk = selected && span == null;
    final open = span != null && span.left;
    final label = Container(
      height: 15,
      padding: EdgeInsets.only(left: open ? 2 : 3, right: 2),
      decoration: BoxDecoration(
        color: onInk ? F2Tokens.paper.withValues(alpha: .16) : F2Tokens.surface,
        borderRadius: BorderRadius.horizontal(
          left: Radius.circular(open ? 0 : 3),
          right: Radius.circular(span != null && span.right ? 0 : 3),
        ),
        border: open
            ? null
            : Border(
                left: BorderSide(
                  color: onInk ? F2Tokens.paper : F2Tokens.inkSoft,
                  width: 2,
                ),
              ),
      ),
      alignment: Alignment.centerLeft,
      // A RichText so the agenda keeps the only Text of each title; the tooltip carries it for assistive tech.
      child: RichText(
        maxLines: 1,
        softWrap: false,
        overflow: TextOverflow.clip,
        textScaler: MediaQuery.textScalerOf(context).clamp(maxScaleFactor: 1.2),
        text: TextSpan(
          text: span == null || span.title ? title : '',
          style: f2Text(
            F2Tokens.typeAside,
            color: onInk ? F2Tokens.paper : F2Tokens.ink,
            weight: FontWeight.w600,
            height: 1.2,
          ),
        ),
      ),
    );
    if (span == null || (!span.left && !span.right)) return label;
    return SizedBox(
      height: 15,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          Positioned(
            left: span.left ? -_bleed : 0,
            right: span.right ? -_bleed : 0,
            top: 0,
            bottom: 0,
            child: label,
          ),
        ],
      ),
    );
  }
}

class _DayAgenda extends StatelessWidget {
  const _DayAgenda({
    required this.day,
    required this.events,
    required this.memories,
    required this.compact,
    required this.onMemory,
    required this.app,
    this.open,
    this.onAdd,
    this.onEdit,
  });

  final AppController app;
  final MemoryDate? open;

  final DateTime day;
  final List<wire.CalendarEvent> events;
  final List<MemoryDate> memories;
  final bool compact;
  final ValueChanged<MemoryDate> onMemory;
  final VoidCallback? onAdd;
  final ValueChanged<wire.CalendarEvent>? onEdit;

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
        Row(
          children: [
            Expanded(
              child: KoreanText(
                '${day.month}월 ${day.day}일',
                style: f2Text(
                  compact ? F2Tokens.typeBody : F2Tokens.typeTitle,
                  weight: FontWeight.w800,
                ),
              ),
            ),
            if (onAdd case final add?)
              TextButton(
                key: const ValueKey('calendar-add-event'),
                style: f2ButtonStyle(
                  side: const BorderSide(color: F2Tokens.lineStrong),
                ),
                onPressed: add,
                child: const KoreanText('일정 추가'),
              ),
          ],
        ),
        if (events.isEmpty && memories.isEmpty)
          KoreanText('이날의 일정과 기억이 없어요.', style: f2Text(F2Tokens.typeSupport)),
        for (final event in events)
          _EventRow(
            key: ValueKey('calendar-event-${event.id}'),
            onTap: onEdit == null ? null : () => onEdit!(event),
            child: Container(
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
          ),
        for (final memory in memories)
          _MemoryRow(
            app: app,
            memory: memory,
            open: open == memory,
            onTap: () => onMemory(memory),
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
          app: widget.app,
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

class _EventRow extends StatelessWidget {
  const _EventRow({super.key, required this.child, this.onTap});

  final Widget child;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    if (onTap == null) return child;
    return Semantics(
      button: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: f2TapSize),
          child: child,
        ),
      ),
    );
  }
}

const _seoul = Duration(hours: 9);

/// Seoul wall time of an instant, as a UTC DateTime holding the Seoul fields.
DateTime _seoulWall(String iso) => DateTime.parse(iso).toUtc().add(_seoul);

/// Add an event on [day], or edit or delete [event]. Title, date, start and end only.

Future<void> showEventEditor(
  BuildContext context,
  AppController app, {
  required DateTime day,
  wire.CalendarEvent? event,
}) => showModalBottomSheet<void>(
  context: context,
  isScrollControlled: true,
  backgroundColor: F2Tokens.raised,
  shape: const RoundedRectangleBorder(
    borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
  ),
  builder: (context) => _EventEditor(app: app, day: day, event: event),
);

class _EventEditor extends StatefulWidget {
  const _EventEditor({required this.app, required this.day, this.event});

  final AppController app;
  final DateTime day;
  final wire.CalendarEvent? event;

  @override
  State<_EventEditor> createState() => _EventEditorState();
}

class _EventEditorState extends State<_EventEditor> {
  late final _title = TextEditingController(text: widget.event?.title ?? '');
  // Seoul wall times held in UTC fields, as the rest of this file does.
  late DateTime _start;
  late DateTime _end;
  bool _editingEnd = false;
  String? _problem;

  @override
  void initState() {
    super.initState();
    if (widget.event case final event?) {
      _start = _seoulWall(event.start);
      _end = _seoulWall(event.end);
    } else {
      final day = widget.day;
      _start = DateTime.utc(day.year, day.month, day.day, 10);
      _end = DateTime.utc(day.year, day.month, day.day, 11);
    }
  }

  @override
  void dispose() {
    _title.dispose();
    super.dispose();
  }

  void _picked(DateTime value) {
    final wall = DateTime.utc(
      value.year,
      value.month,
      value.day,
      value.hour,
      value.minute,
    );
    setState(() {
      if (_editingEnd) {
        _end = wall;
      } else {
        // Moving the start keeps the length, as a phone calendar does.
        final length = _end.difference(_start);
        _start = wall;
        _end = wall.add(length.isNegative ? const Duration(hours: 1) : length);
      }
      _problem = null;
    });
  }

  Future<void> _save() async {
    final title = _title.text.trim();
    if (title.isEmpty) {
      setState(() => _problem = '일정 이름을 적어 주세요.');
      return;
    }
    if (!_end.isAfter(_start)) {
      setState(() => _problem = '끝나는 시각을 시작보다 늦게 골라 주세요.');
      return;
    }
    final navigator = Navigator.of(context);
    await widget.app.saveEvent(
      id: widget.event?.id,
      title: title,
      start: _start.subtract(_seoul),
      end: _end.subtract(_seoul),
    );
    navigator.pop();
  }

  Future<void> _delete() async {
    final navigator = Navigator.of(context);
    await widget.app.deleteEvent(widget.event!.id);
    navigator.pop();
  }

  @override
  Widget build(BuildContext context) {
    final field = f2Text(F2Tokens.typeBody, weight: FontWeight.w600);
    final shown = _editingEnd ? _end : _start;
    final minute = shown.minute - shown.minute % 5;
    return Padding(
      padding: EdgeInsets.fromLTRB(
        20,
        22,
        20,
        20 + MediaQuery.viewInsetsOf(context).bottom,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 12,
        children: [
          KoreanText(
            widget.event == null ? '일정 추가' : '일정 수정',
            style: f2Text(F2Tokens.typeTitle, weight: FontWeight.w800),
          ),
          TextField(
            key: const ValueKey('event-title'),
            controller: _title,
            autofocus: widget.event == null,
            textInputAction: TextInputAction.done,
            style: field,
            decoration: const InputDecoration(
              hintText: '일정 이름',
              border: OutlineInputBorder(borderRadius: f2Tile),
            ),
            onChanged: (_) => setState(() => _problem = null),
          ),
          Row(
            children: [
              Expanded(
                child: _WhenStamp(
                  key: const ValueKey('event-start'),
                  label: '시작',
                  at: _start,
                  active: !_editingEnd,
                  onTap: () => setState(() => _editingEnd = false),
                ),
              ),
              const Icon(Icons.chevron_right, color: F2Tokens.muted),
              Expanded(
                child: _WhenStamp(
                  key: const ValueKey('event-end'),
                  label: '끝',
                  at: _end,
                  active: _editingEnd,
                  onTap: () => setState(() => _editingEnd = true),
                ),
              ),
            ],
          ),
          const Divider(height: 1, color: F2Tokens.line),
          SizedBox(
            height: 180,
            child: CupertinoDatePicker(
              // A new picker per side, so it opens on that side's time.
              key: ValueKey(
                _editingEnd ? 'event-picker-end' : 'event-picker-start',
              ),
              mode: CupertinoDatePickerMode.dateAndTime,
              minuteInterval: 5,
              use24hFormat: false,
              initialDateTime: DateTime(
                shown.year,
                shown.month,
                shown.day,
                shown.hour,
                minute,
              ),
              onDateTimeChanged: _picked,
            ),
          ),
          if (_problem case final problem?) F2Notice(problem, error: true),
          FilledButton(
            key: const ValueKey('event-save'),
            style: f2ActionStyle(),
            onPressed: _save,
            child: const KoreanText('저장'),
          ),
          if (widget.event != null)
            TextButton(
              key: const ValueKey('event-delete'),
              style: f2ActionStyle(primary: false),
              onPressed: _delete,
              child: const KoreanText('삭제'),
            ),
        ],
      ),
    );
  }
}

const _weekdays = ['월', '화', '수', '목', '금', '토', '일'];

/// One end of an event in the editor: "26. 12. 22.(화)" over "오후 8:00"; the side being picked is orange.
class _WhenStamp extends StatelessWidget {
  const _WhenStamp({
    super.key,
    required this.label,
    required this.at,
    required this.active,
    required this.onTap,
  });

  final String label;
  final DateTime at;
  final bool active;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final color = active ? F2Tokens.now : F2Tokens.ink;
    final year = (at.year % 100).toString().padLeft(2, '0');
    final date = '$year. ${at.month}. ${at.day}.(${_weekdays[at.weekday - 1]})';
    final hour = at.hour % 12 == 0 ? 12 : at.hour % 12;
    final time =
        '${at.hour < 12 ? '오전' : '오후'} $hour:${at.minute.toString().padLeft(2, '0')}';
    return Semantics(
      button: true,
      selected: active,
      label: '$label $date $time',
      excludeSemantics: true,
      child: InkWell(
        borderRadius: f2Tile,
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: f2TapSize),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 6),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.center,
              spacing: 2,
              children: [
                KoreanText(
                  date,
                  style: f2Text(
                    F2Tokens.typeSupport,
                    color: color,
                    weight: FontWeight.w600,
                    numbers: true,
                  ),
                ),
                FittedBox(
                  fit: BoxFit.scaleDown,
                  child: KoreanText(
                    time,
                    style: f2Text(
                      F2Tokens.typeTitle,
                      color: color,
                      weight: FontWeight.w700,
                      numbers: true,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// A memory on the day's list: the event it prepared for and the verdict, then the order in one line.
class _MemoryRow extends StatelessWidget {
  const _MemoryRow({
    required this.app,
    required this.memory,
    required this.open,
    required this.onTap,
  });

  final AppController app;
  final MemoryDate memory;
  final bool open;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final rationale = app.rationaleFor(memory.episodeId);
    final verdict = switch (rationale?.observations
        .where((row) => row.cardId == memory.cardId)
        .firstOrNull
        ?.verdict) {
      wire.Verdict.MATCH => '예상대로 쓰였어요',
      wire.Verdict.STOPPED => '멈추셨어요',
      wire.Verdict.UNCONFIRMED => '확인하지 못했어요',
      null => null,
    };
    final event = cardEvent(app, memory.episodeId, memory.cardId)?.title;
    final title = [event ?? '준비', ?verdict].join(' · ');
    final types = <String>{
      for (final item
          in app.pastEpisode(memory.episodeId)?.items ??
              const <wire.EpisodeItem>[])
        if (item.type.isNotEmpty) item.type,
    }.toList();
    final items = types.isEmpty
        ? null
        : types.length > 3
        ? '${types.take(3).join(', ')} 외 ${types.length - 3}개'
        : types.join(', ');
    return Semantics(
      button: true,
      expanded: open,
      child: Material(
        key: ValueKey('calendar-memory-${memory.episodeId}'),
        color: F2Tokens.raised,
        borderRadius: f2Tile,
        child: InkWell(
          borderRadius: f2Tile,
          onTap: onTap,
          child: Container(
            constraints: const BoxConstraints(minHeight: f2TapSize),
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
            decoration: BoxDecoration(
              borderRadius: f2Tile,
              border: Border.all(color: open ? F2Tokens.now : F2Tokens.line),
            ),
            child: Row(
              spacing: 10,
              children: [
                const Icon(Icons.bookmark, size: 16, color: F2Tokens.now),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    spacing: 3,
                    children: [
                      KoreanText(
                        title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: f2Text(
                          F2Tokens.typeSupport,
                          weight: FontWeight.w800,
                        ),
                      ),
                      if (items != null)
                        KoreanText(
                          items,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: f2Text(
                            F2Tokens.typeSupport,
                            color: F2Tokens.muted,
                          ),
                        ),
                    ],
                  ),
                ),
                Icon(
                  open ? Icons.expand_less : Icons.expand_more,
                  size: 18,
                  color: F2Tokens.muted,
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
