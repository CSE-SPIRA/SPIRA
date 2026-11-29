// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../contracts.dart' as wire;
import '../f2_tokens.g.dart';
import '../korean_text.dart';
import 'f2_style.dart';
import 'labels.dart';
import 'order_extraction.dart';
import 'preparation_line.dart';

class MemorySheet extends StatelessWidget {
  const MemorySheet({
    super.key,
    required this.rationale,
    required this.cardIds,
    this.episode,
    this.startsAt,
    this.mainCards = const [],
    this.onAcknowledge,
  });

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
        spacing: 16,
        children: [
          for (final (index, cardId) in cardIds.indexed)
            _MemoryRecord(
              rationale,
              cardId,
              startsAt: index == 0 ? startsAt : null,
              card: mainCards
                  .where((card) => card.cardId == cardId)
                  .firstOrNull,
            ),
          if (episode case final order?)
            OrderItems(episode: order, showHeading: false, cues: cues),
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
  const _MemoryRecord(this.rationale, this.cardId, {this.startsAt, this.card});

  final wire.Rationale? rationale;
  final String cardId;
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
    final start = card?.startsAt ?? startsAt;
    final dateAndTime = start == null ? null : seoulDateAndTime(start);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 16,
      children: [
        Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 6,
          children: [
            KoreanText(
              '이렇게 기억할게요',
              style: f2Text(
                F2Tokens.typeSupport,
                weight: FontWeight.w800,
                tracking: -.01,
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
                F2Tokens.typeHero,
                weight: FontWeight.w800,
                height: 1.16,
                tracking: -.04,
              ),
            ),
            if (intent != null)
              KoreanText(
                intent.intentText,
                style: f2Text(
                  F2Tokens.typeSupport,
                  color: F2Tokens.inkSoft,
                  height: 1.48,
                ),
              ),
            if (dateAndTime case (final date, final time))
              KoreanText.rich(
                TextSpan(
                  children: [
                    TextSpan(
                      text: date,
                      style: const TextStyle(fontWeight: FontWeight.w800),
                    ),
                    TextSpan(text: ' $time'),
                  ],
                ),
                style: f2Text(
                  F2Tokens.typeSupport,
                  color: F2Tokens.muted,
                  tracking: -.01,
                ),
              ),
          ],
        ),
        if (tasks.isNotEmpty || cardLines.isNotEmpty)
          Column(
            spacing: 4,
            children: [
              for (final task in tasks)
                _MemoryLine(
                  text: task.line,
                  state: task.state,
                  feedback: feedback[task.taskId],
                  line: cardLines.remove(task.taskId),
                  card: card,
                ),
              for (final line in cardLines.values)
                _MemoryLine(
                  text: line.text,
                  state: line.state,
                  feedback: feedback[line.taskId],
                  line: line,
                  card: card,
                ),
            ],
          ),
      ],
    );
  }
}

class _MemoryLine extends StatelessWidget {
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
  Widget build(BuildContext context) {
    final outcome = endLabel(line?.endState);
    final off = state == wire.LineState.OFF;
    final changed = state == wire.LineState.USER_CHANGED;
    final statusColor = switch (state) {
      wire.LineState.BLOCKED ||
      wire.LineState.FAILED ||
      wire.LineState.UNKNOWN => F2Tokens.error,
      wire.LineState.OFF => F2Tokens.muted,
      _ => F2Tokens.inkSoft,
    };
    return Container(
      padding: const EdgeInsets.fromLTRB(12, 10, 10, 10),
      decoration: BoxDecoration(
        color: changed ? F2Tokens.surface : Colors.transparent,
        borderRadius: f2Tile,
        border: Border.all(
          color: off ? F2Tokens.lineStrong : Colors.transparent,
        ),
      ),
      child: LayoutBuilder(
        builder: (context, constraints) => Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 10,
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                spacing: 2,
                children: [
                  if (line case final timedLine?)
                    ?lineTimingText(timedLine, card!),
                  KoreanText(
                    normalizeKelvin(text),
                    style: f2Text(
                      F2Tokens.typeBody,
                      color: off ? F2Tokens.muted : F2Tokens.ink,
                      weight: off ? FontWeight.w500 : FontWeight.w700,
                      height: 1.35,
                      tracking: -.02,
                    ),
                  ),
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
                  if (line?.note case final note?
                      when note.isNotEmpty && note != outcome)
                    KoreanText(
                      note,
                      style: f2Text(F2Tokens.typeSupport, color: statusColor),
                    ),
                ],
              ),
            ),
            ConstrainedBox(
              constraints: BoxConstraints(maxWidth: constraints.maxWidth * .42),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.end,
                spacing: 6,
                children: [
                  F2LineStatus(state, color: statusColor),
                  if (feedback case final result?)
                    Container(
                      decoration: BoxDecoration(
                        color: changed ? F2Tokens.person : F2Tokens.surface,
                        borderRadius: f2Round,
                      ),
                      padding: const EdgeInsets.symmetric(
                        horizontal: 8,
                        vertical: 2,
                      ),
                      child: KoreanText(
                        switch (result) {
                          wire.TaskFeedback.OFF => '끔',
                          wire.TaskFeedback.CHANGED => '바꿈',
                          wire.TaskFeedback.KEPT => '그대로',
                        },
                        style: f2Text(
                          F2Tokens.typeAside,
                          color: changed ? F2Tokens.paper : F2Tokens.inkSoft,
                          weight: FontWeight.w700,
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
