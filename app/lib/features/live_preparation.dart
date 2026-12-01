// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../app_controller.dart';
import '../contracts.dart' as wire;
import '../f2_tokens.g.dart';
import '../korean_text.dart';
import 'card_event.dart';
import 'f2_style.dart';
import 'preparation_line.dart';

class LivePreparation extends StatelessWidget {
  LivePreparation({required this.app, required this.card})
    : super(key: ValueKey(card.cardId));

  final AppController app;
  final wire.Card card;

  Future<void> _confirmStop(BuildContext context) async {
    final confirmed = await showDialog<bool>(
      context: context,
      animationStyle: MediaQuery.disableAnimationsOf(context)
          ? AnimationStyle.noAnimation
          : null,
      builder: (context) => AlertDialog(
        backgroundColor: reviewPaper,
        surfaceTintColor: Colors.transparent,
        shape: const RoundedRectangleBorder(borderRadius: f2Panel),
        title: KoreanText(
          '이 준비를 멈출까요?',
          style: f2Text(22, weight: FontWeight.w800, height: 1.35),
        ),
        actions: [
          TextButton(
            style: f2ButtonStyle(
              background: const Color(0xFFFBF3EB),
              side: const BorderSide(color: reviewLine),
            ),
            onPressed: () => Navigator.pop(context, false),
            child: const KoreanText('취소'),
          ),
          FilledButton(
            style: FilledButton.styleFrom(
              minimumSize: const Size(72, f2TapSize),
              backgroundColor: const Color(0xFFFAE7D9),
              foregroundColor: reviewInk,
              side: const BorderSide(color: Color(0xFFDDAD98)),
              textStyle: f2Text(14, weight: FontWeight.w700),
            ),
            onPressed: () => Navigator.pop(context, true),
            child: const KoreanText('멈추기'),
          ),
        ],
      ),
    );
    if (confirmed != true || !context.mounted) return;
    final latest = app.cards[card.cardId];
    if (latest != null) await app.stop(latest);
  }

  // One fixed card from the plan until the end (12-01): the intent sentence leads, the lines follow, and a
  // running line is marked in place. Times, progress and the house plan are left to the presenter page.
  @override
  Widget build(BuildContext context) {
    final stopPending = app.stopPending(card.cardId);
    final stopUncertain = app.stopUncertain(card.cardId);
    final stop = !card.stopped && card.buttons.contains(wire.CardButton.STOP)
        ? _StopButton(
            label: stopUncertain ? '멈추기 다시 요청' : '멈추기',
            onPressed: !app.canControl || (stopPending && !stopUncertain)
                ? null
                : () => _confirmStop(context),
          )
        : null;
    final current = card.stopped ? const <String>{} : currentTasks(app, card);
    final notice = stopPending
        ? '요청함'
        : card.stopped
        ? '이 준비가 중지됐어요.'
        : null;
    final event = cardEvent(app, card.episodeId, card.cardId);
    return Card(
      key: ValueKey(('preparation-card', card.cardId)),
      semanticContainer: false,
      color: reviewPaper,
      surfaceTintColor: Colors.transparent,
      margin: EdgeInsets.zero,
      elevation: 0,
      shape: const RoundedRectangleBorder(
        borderRadius: f2Panel,
        side: BorderSide(color: reviewLine),
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            key: const ValueKey('card-lead'),
            padding: const EdgeInsets.fromLTRB(17, 9, 17, 17),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              spacing: 4,
              children: [
                if (stop != null || event != null)
                  Row(
                    spacing: 8,
                    children: [
                      Expanded(
                        child: event != null
                            ? CardEventLine(event)
                            : const SizedBox.shrink(),
                      ),
                      ?stop,
                    ],
                  ),
                _Lead(card.text),
              ],
            ),
          ),
          if (notice != null) _CardNotice(notice),
          if (app.controlErrors[card.cardId] case final error?)
            _CardNotice(error),
          if (card.lines.isNotEmpty)
            const Divider(height: 1, color: reviewLine),
          if (card.lines.isNotEmpty)
            Padding(
              padding: const EdgeInsets.fromLTRB(6, 1, 6, 7),
              child: Column(
                children: [
                  for (final (index, line) in card.lines.indexed) ...[
                    if (index > 0)
                      const Padding(
                        padding: EdgeInsets.symmetric(horizontal: 11),
                        child: Divider(height: 1, color: reviewLine),
                      ),
                    ConstrainedBox(
                      constraints: const BoxConstraints(minHeight: 79),
                      child: PreparationLine(
                        key: ValueKey((card.cardId, line.taskId)),
                        card: card,
                        line: line,
                        tiled: false,
                        echoed: false,
                        pending: app.linePending(card, line),
                        canSwitch: app.canSwitch(card, line),
                        onToggle: () => app.switchLine(card, line),
                        current: current.contains(line.taskId),
                      ),
                    ),
                  ],
                ],
              ),
            ),
        ],
      ),
    );
  }
}

class _Lead extends StatelessWidget {
  const _Lead(this.text);

  final String text;

  @override
  Widget build(BuildContext context) {
    final long = text.runes.length > 28;
    return Semantics(
      header: true,
      child: KoreanText(
        text,
        style: f2Text(
          long ? F2Tokens.typeTitle : F2Tokens.typeHero,
          weight: FontWeight.w800,
          height: long ? 1.24 : 1.18,
          tracking: -.04,
        ),
      ),
    );
  }
}

class _StopButton extends StatelessWidget {
  const _StopButton({required this.label, this.onPressed});

  final String label;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) => Align(
    alignment: Alignment.centerRight,
    child: OutlinedButton(
      style: OutlinedButton.styleFrom(
        minimumSize: const Size.square(f2TapSize),
        padding: EdgeInsets.zero,
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
        visualDensity: VisualDensity.standard,
        side: BorderSide.none,
        shape: const StadiumBorder(),
      ),
      onPressed: onPressed,
      child: Ink(
        decoration: BoxDecoration(
          color: onPressed == null
              ? F2Tokens.surfaceDisabled
              : F2Tokens.surface,
          borderRadius: f2Round,
        ),
        padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 6),
        child: KoreanText(
          label,
          style: f2Text(
            F2Tokens.typeSupport,
            color: onPressed == null ? F2Tokens.muted : F2Tokens.inkSoft,
            weight: FontWeight.w600,
            height: 1.45,
          ),
        ),
      ),
    ),
  );
}

class _CardNotice extends StatelessWidget {
  const _CardNotice(this.text);

  final String text;

  @override
  Widget build(BuildContext context) => Semantics(
    liveRegion: true,
    child: Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: const BoxDecoration(
        color: F2Tokens.errorSoft,
        borderRadius: f2Tile,
      ),
      child: KoreanText(
        text,
        style: f2Text(
          F2Tokens.typeSupport,
          color: F2Tokens.error,
          weight: FontWeight.w700,
        ),
      ),
    ),
  );
}
