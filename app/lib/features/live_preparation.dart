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
        title: const KoreanText('이 준비를 멈출까요?'),
        content: const KoreanText('이 카드의 준비만 멈춰요.'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const KoreanText('취소'),
          ),
          FilledButton(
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
    final sections = <Widget>[
      DecoratedBox(
        key: const ValueKey('card-lead'),
        decoration: const BoxDecoration(
          color: F2Tokens.raised,
          borderRadius: f2Panel,
        ),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(18, 20, 18, 22),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 10,
            children: [
              if (cardEvent(app, card.episodeId, card.cardId) case final event?)
                CardEventLine(event),
              _Lead(card.text),
            ],
          ),
        ),
      ),
      ?stop,
      if (notice != null) _CardNotice(notice),
      if (app.controlErrors[card.cardId] case final error?) _CardNotice(error),
      if (card.lines.isNotEmpty)
        Column(
          spacing: 7,
          children: [
            for (final line in card.lines)
              PreparationLine(
                key: ValueKey((card.cardId, line.taskId)),
                card: card,
                line: line,
                tiled: true,
                echoed: false,
                pending: app.linePending(card, line),
                canSwitch: app.canSwitch(card, line),
                onToggle: () => app.switchLine(card, line),
                current: current.contains(line.taskId),
              ),
          ],
        ),
    ];
    return Card(
      semanticContainer: false,
      color: Colors.transparent,
      margin: EdgeInsets.zero,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: F2Tokens.space12,
        children: sections,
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
