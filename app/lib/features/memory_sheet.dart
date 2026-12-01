import 'dart:typed_data';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../app_controller.dart';
import '../contracts.dart' as wire;
import '../f2_tokens.g.dart';
import '../korean_text.dart';
import 'card_event.dart';
import 'f2_style.dart';
import 'labels.dart';
import 'order_extraction.dart';
import 'preparation_line.dart';
import 'preparations.dart' show openOrderScreenshots;

/// What the house did for one order, in four parts that fit one screen (12-01): the day and the event, the verdict,
/// the intent, the preparation lines with one result each, and the order as one line (its screenshot when this phone
/// still has it). Main shows it after the episode closes; Calendar reopens it.
class MemorySheet extends StatelessWidget {
  const MemorySheet({
    super.key,
    required this.app,
    required this.rationale,
    required this.cardIds,
    this.episode,
    this.startsAt,
    this.mainCards = const [],
    this.onAcknowledge,
  });

  final AppController app;
  final wire.Rationale? rationale;
  final List<String> cardIds;
  final wire.Episode? episode;
  final String? startsAt;
  final List<wire.Card> mainCards;
  final VoidCallback? onAcknowledge;

  @override
  Widget build(BuildContext context) {
    final cues = {
      for (final intent in rationale?.intents ?? const <wire.IntentElement>[])
        if (cardIds.contains(intent.cardId)) ...intent.basis.intent,
    };
    return MemoryPanel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 20,
        children: [
          for (final (index, cardId) in cardIds.indexed)
            _MemoryRecord(
              app,
              rationale,
              cardId,
              episodeId: episode?.episodeId ?? rationale?.episodeId,
              startsAt: index == 0 ? startsAt : null,
              card: mainCards
                  .where((card) => card.cardId == cardId)
                  .firstOrNull,
            ),
          if (episode case final order?)
            _MemoryOrder(
              order: order,
              cues: cues,
              images: app.orderImages(order.episodeId),
            ),
          if (onAcknowledge case final acknowledge?)
            TextButton(
              style: f2ButtonStyle(
                background: F2Tokens.ink,
                foreground: F2Tokens.paper,
                shape: const RoundedRectangleBorder(borderRadius: f2Tile),
                padding: const EdgeInsets.symmetric(
                  horizontal: 18,
                  vertical: 13,
                ),
                fontSize: F2Tokens.typeBody,
              ),
              onPressed: acknowledge,
              child: const KoreanText('확인'),
            ),
        ],
      ),
    );
  }
}

TextStyle _sectionLabel() => f2Text(
  F2Tokens.typeAside,
  color: F2Tokens.muted,
  weight: FontWeight.w800,
  tracking: .01,
);

class MemoryPanel extends StatelessWidget {
  const MemoryPanel({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 20),
    decoration: BoxDecoration(
      color: F2Tokens.raised,
      borderRadius: f2Panel,
      border: Border.all(color: F2Tokens.line),
      boxShadow: const [f2RaisedShadow],
    ),
    child: child,
  );
}

class _MemoryRecord extends StatelessWidget {
  const _MemoryRecord(
    this.app,
    this.rationale,
    this.cardId, {
    this.episodeId,
    this.startsAt,
    this.card,
  });

  final AppController app;
  final wire.Rationale? rationale;
  final String cardId;
  final String? episodeId;
  final String? startsAt;
  final wire.Card? card;

  @override
  Widget build(BuildContext context) {
    final intent = rationale?.intents
        .where((intent) => intent.cardId == cardId)
        .firstOrNull;
    final observation = rationale?.observations
        .where((observation) => observation.cardId == cardId)
        .firstOrNull;
    final feedback = {
      for (final entry
          in observation?.taskFeedback ?? const <wire.TaskFeedbackElement>[])
        entry.taskId: entry.user,
    };
    final tasks =
        rationale?.tasks.where((task) => task.cardId == cardId) ??
        const <wire.Task>[];
    final cardLines = {
      for (final line in card?.lines ?? const <wire.LineElement>[])
        line.taskId: line,
    };
    final rows = [
      for (final task in tasks)
        (
          text: task.line,
          state: task.state,
          feedback: feedback[task.taskId],
          line: cardLines.remove(task.taskId),
        ),
      for (final line in cardLines.values)
        (
          text: line.text,
          state: line.state,
          feedback: feedback[line.taskId],
          line: line,
        ),
    ];
    final event = episodeId == null ? null : cardEvent(app, episodeId!, cardId);
    final start = card?.startsAt ?? startsAt;
    final day = start == null ? null : seoulDateAndTime(start).$1;
    final heading = switch ((event, day)) {
      ((when: final at, title: final title?), _) => '$at · $title',
      ((when: final at, title: null), _) => '$at 일정',
      (null, final day?) => day,
      _ => null,
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 16,
      children: [
        Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 4,
          children: [
            if (heading != null)
              KoreanText(
                heading,
                key: ValueKey('memory-heading-$cardId'),
                style: f2Text(
                  F2Tokens.typeSupport,
                  color: F2Tokens.inkSoft,
                  weight: FontWeight.w700,
                  numbers: true,
                ),
              ),
            KoreanText(
              switch (observation?.verdict) {
                wire.Verdict.MATCH => '예상대로 쓰였어요',
                wire.Verdict.STOPPED => '멈추셨어요',
                wire.Verdict.UNCONFIRMED => '확인하지 못했어요',
                null => '아직 판정 전',
              },
              style: f2Text(
                F2Tokens.typeTitle,
                weight: FontWeight.w800,
                height: 1.22,
                tracking: -.035,
              ),
            ),
          ],
        ),
        if (intent != null)
          Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 4,
            children: [
              KoreanText('의도', style: _sectionLabel()),
              KoreanText(
                intent.intentText,
                style: f2Text(
                  F2Tokens.typeBody,
                  color: F2Tokens.ink,
                  height: 1.45,
                ),
              ),
            ],
          ),
        if (rows.isNotEmpty)
          Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 2,
            children: [
              KoreanText('준비 ${rows.length}가지', style: _sectionLabel()),
              const SizedBox(height: 2),
              for (final row in rows)
                _MemoryLine(
                  text: row.text,
                  state: row.state,
                  feedback: row.feedback,
                  line: row.line,
                  card: card,
                ),
            ],
          ),
      ],
    );
  }
}

/// One preparation line with a single result on the right: the person's reaction when there was one, else what
/// the house did. Timing, restoration and the Server's note open on tap.
class _MemoryLine extends StatefulWidget {
  const _MemoryLine({
    required this.text,
    required this.state,
    required this.feedback,
    required this.line,
    required this.card,
  });

  final String text;
  final wire.LineState state;
  final wire.TaskFeedback? feedback;
  final wire.LineElement? line;
  final wire.Card? card;

  @override
  State<_MemoryLine> createState() => _MemoryLineState();
}

class _MemoryLineState extends State<_MemoryLine> {
  bool _open = false;

  @override
  Widget build(BuildContext context) {
    final line = widget.line;
    final card = widget.card;
    final result = switch (widget.feedback) {
      wire.TaskFeedback.OFF => wire.LineState.OFF,
      wire.TaskFeedback.CHANGED => wire.LineState.USER_CHANGED,
      _ => widget.state,
    };
    final touched =
        result == wire.LineState.OFF || result == wire.LineState.USER_CHANGED;
    final outcome = endLabel(line?.endState);
    final note = line?.note;
    final timing = line != null && card != null
        ? lineTimingText(line, card)
        : null;
    final details = [
      ?timing,
      if (outcome != null)
        KoreanText(
          outcome,
          style: f2Text(
            F2Tokens.typeSupport,
            color:
                line?.endState == wire.EndState.RESTORE_FAILED ||
                    line?.endState == wire.EndState.WITHHELD
                ? F2Tokens.error
                : F2Tokens.inkSoft,
            weight: FontWeight.w600,
          ),
        ),
      if (note != null && note.isNotEmpty && note != outcome)
        KoreanText(
          note,
          style: f2Text(F2Tokens.typeSupport, color: F2Tokens.inkSoft),
        ),
    ];
    final statusColor = switch (result) {
      wire.LineState.BLOCKED ||
      wire.LineState.FAILED ||
      wire.LineState.UNKNOWN => F2Tokens.error,
      wire.LineState.OFF => F2Tokens.muted,
      _ => F2Tokens.inkSoft,
    };
    final row = Container(
      constraints: const BoxConstraints(minHeight: f2TapSize),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      decoration: BoxDecoration(
        color: touched ? F2Tokens.surface : Colors.transparent,
        borderRadius: f2Tile,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 4,
        children: [
          Row(
            spacing: 10,
            children: [
              Expanded(
                child: KoreanText(
                  normalizeKelvin(widget.text),
                  style: f2Text(
                    F2Tokens.typeSupport,
                    color: result == wire.LineState.OFF
                        ? F2Tokens.muted
                        : F2Tokens.ink,
                    weight: FontWeight.w700,
                    height: 1.35,
                  ),
                ),
              ),
              F2LineStatus(result, color: statusColor),
            ],
          ),
          if (_open) ...details,
        ],
      ),
    );
    if (details.isEmpty) return row;
    return Semantics(
      button: true,
      expanded: _open,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: () => setState(() => _open = !_open),
        child: row,
      ),
    );
  }
}

/// The order as one line: its screenshot when this phone still has it, the count and a few names; the full list
/// opens on tap. The Server never keeps screenshots.
class _MemoryOrder extends StatefulWidget {
  const _MemoryOrder({
    required this.order,
    required this.cues,
    required this.images,
  });

  final wire.Episode order;
  final Set<String> cues;
  final List<Uint8List> images;

  @override
  State<_MemoryOrder> createState() => _MemoryOrderState();
}

class _MemoryOrderState extends State<_MemoryOrder> {
  bool _open = false;

  @override
  Widget build(BuildContext context) {
    final order = widget.order;
    final items = order.items;
    final names = widget.cues
        .where((type) => items.any((item) => item.type == type))
        .take(2)
        .toList();
    if (names.isEmpty && items.isNotEmpty) names.add(items.first.name);
    final count = order.itemCount;
    final summary = [
      '$count개',
      if (names.isNotEmpty)
        '${names.join(', ')}${count > names.length ? ' 외 ${count - names.length}개' : ''}',
    ].join(' · ');
    final photo = widget.images.firstOrNull;
    return Column(
      key: const ValueKey('memory-order'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 6,
      children: [
        KoreanText('주문', style: _sectionLabel()),
        Row(
          spacing: 10,
          children: [
            if (photo != null)
              Tooltip(
                message: '주문 사진 크게 보기',
                child: Semantics(
                  button: true,
                  child: GestureDetector(
                    onTap: () =>
                        openOrderScreenshots(context, widget.images, 0),
                    child: SizedBox.square(
                      dimension: f2TapSize,
                      child: Align(
                        alignment: Alignment.centerLeft,
                        child: OrderPicture(
                          photo,
                          width: 32,
                          height: 40,
                          thumbnail: true,
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            Expanded(
              child: Semantics(
                button: true,
                expanded: _open,
                child: GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => setState(() => _open = !_open),
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(minHeight: f2TapSize),
                    child: Row(
                      children: [
                        Expanded(
                          child: KoreanText(
                            summary,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: f2Text(
                              F2Tokens.typeSupport,
                              color: F2Tokens.ink,
                              weight: FontWeight.w600,
                            ),
                          ),
                        ),
                        Icon(
                          _open ? Icons.expand_less : Icons.expand_more,
                          size: 18,
                          color: F2Tokens.muted,
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ],
        ),
        if (_open)
          OrderItems(episode: order, showHeading: false, cues: widget.cues),
      ],
    );
  }
}
