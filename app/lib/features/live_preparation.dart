// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../app_controller.dart';
import '../contracts.dart' as wire;
import '../f2_tokens.g.dart';
import '../korean_text.dart';
import 'f2_style.dart';
import 'house_plan.dart';
import 'labels.dart';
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

  String? _nextStart() {
    String? earliest;
    for (final line in card.lines) {
      final time = line.when?.time;
      if (line.state == wire.LineState.SCHEDULED &&
          time != null &&
          (earliest == null ||
              DateTime.parse(time).isBefore(DateTime.parse(earliest)))) {
        earliest = time;
      }
    }
    return earliest ?? card.startsAt;
  }

  @override
  Widget build(BuildContext context) {
    final summary = card.summary;
    final running = card.lines
        .where((line) => line.state == wire.LineState.RUNNING)
        .toList();
    final waiting = summary.waitingFor;
    final held =
        card.startsAt == null &&
        (card.template.startsWith('held') ||
            card.lines.any((line) => line.state == wire.LineState.HELD));
    final finished =
        card.stopped ||
        (running.isEmpty &&
            waiting == null &&
            (card.lines.any((line) => line.state == wire.LineState.FAILED) ||
                (summary.total > 0 && summary.done == summary.total)));
    final inProgress =
        !finished &&
        (running.isNotEmpty || (waiting == null && summary.done > 0));
    final preStart = !finished && !inProgress && !held;
    final lead = switch ((finished, inProgress, held, waiting, _nextStart())) {
      _ when card.stopped || held => card.text,
      (true, _, _, _, _) =>
        card.lines.any((line) => line.state == wire.LineState.FAILED)
            ? '집이 ${summary.done}가지를\n해 뒀어요'
            : '집이 ${summary.done}가지를 해 뒀어요',
      (_, true, _, _, _) when running.isNotEmpty => running.first.text,
      (_, true, _, _, final next?) => '${seoulDateTime(next)} 다음',
      (_, _, _, final event?, _) => waitingLabel(event),
      (_, _, _, _, final start?) => '${seoulDateTime(start)} 시작',
      _ => null,
    };
    final targetTasks = running.map((line) => line.taskId).toSet();
    final rationale = app.rationaleFor(card.episodeId);
    final targets = {
      for (final task in rationale?.tasks ?? const <wire.Task>[])
        if (task.cardId == card.cardId && targetTasks.contains(task.taskId))
          for (final device in task.devices) device.id,
    };
    final stopPending = app.stopPending(card.cardId);
    final stopUncertain = app.stopUncertain(card.cardId);
    final stop = !card.stopped && card.buttons.contains(wire.CardButton.STOP)
        ? _StopButton(
            label: stopUncertain ? '멈추기 다시 요청' : '멈추기',
            sectionSpacing: inProgress ? F2Tokens.space12 : 0,
            onPressed: !app.canControl || (stopPending && !stopUncertain)
                ? null
                : () => _confirmStop(context),
          )
        : null;
    final plan = HousePlan(
      targets: targets,
      outlined: preStart,
      showOtherDevicesAsDots: running.isNotEmpty,
    );
    final notice = stopPending
        ? '요청함'
        : card.stopped
        ? '이 준비가 중지됐어요.'
        : null;
    final intent = KoreanText(
      card.text,
      style: f2Text(
        preStart ? F2Tokens.typeBody : F2Tokens.typeSupport,
        color: preStart
            ? F2Tokens.ink
            : finished
            ? F2Tokens.muted
            : F2Tokens.inkSoft,
        weight: preStart ? FontWeight.w700 : FontWeight.w500,
        height: preStart ? 1.42 : 1.46,
        tracking: preStart ? -.025 : -.015,
      ),
    );
    final sections = <Widget>[
      if (preStart || lead != null)
        DecoratedBox(
          decoration: const BoxDecoration(
            color: F2Tokens.raised,
            borderRadius: f2Panel,
          ),
          child: Padding(
            padding: EdgeInsets.fromLTRB(
              18,
              waiting != null || finished ? 22 : 24,
              18,
              waiting != null || finished ? 20 : 22,
            ),
            child: preStart
                ? Row(
                    crossAxisAlignment: CrossAxisAlignment.baseline,
                    textBaseline: TextBaseline.alphabetic,
                    spacing: F2Tokens.space12,
                    children: [
                      Expanded(
                        child: _Lead(
                          lead,
                          height: waiting == null ? 1.12 : 1.18,
                        ),
                      ),
                      _Progress(summary, bar: false),
                    ],
                  )
                : Column(
                    spacing: F2Tokens.space16,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (lead != null)
                        _Lead(lead, height: inProgress ? 1.16 : 1.18),
                      if (inProgress && running.isNotEmpty) plan,
                    ],
                  ),
          ),
        ),
      if (inProgress) _Progress(summary, bar: true),
      if (!finished && !held) intent,
      ?stop,
      if (notice != null) _CardNotice(notice),
      if (app.controlErrors[card.cardId] case final error?) _CardNotice(error),
      if (finished && !card.stopped && !held) intent,
      if (preStart) plan,
      if (card.lines.isNotEmpty)
        Container(
          decoration: BoxDecoration(
            border: preStart || held
                ? null
                : const Border(top: BorderSide(color: F2Tokens.line)),
          ),
          padding: EdgeInsets.only(top: preStart || held ? 2 : 10),
          child: Column(
            spacing: preStart || held ? 7 : F2Tokens.space4,
            children: [
              for (final line in card.lines)
                PreparationLine(
                  key: ValueKey((card.cardId, line.taskId)),
                  card: card,
                  line: line,
                  tiled: preStart || held,
                  echoed: line.text == lead,
                  pending: app.linePending(card, line),
                  canSwitch: app.canSwitch(card, line),
                  onToggle: () => app.switchLine(card, line),
                ),
            ],
          ),
        ),
    ];
    return Card(
      semanticContainer: false,
      color: Colors.transparent,
      margin: EdgeInsets.zero,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final (index, section) in sections.indexed) ...[
            // The running Stop target already extends into the section gaps.
            if (index > 0 &&
                (!inProgress ||
                    (section != stop && sections[index - 1] != stop)))
              const SizedBox(height: F2Tokens.space12),
            section,
          ],
        ],
      ),
    );
  }
}

class _Lead extends StatelessWidget {
  const _Lead(this.text, {required this.height});

  final String? text;
  final double height;

  @override
  Widget build(BuildContext context) {
    final label = text;
    if (label == null) return const SizedBox.shrink();
    final long = label.runes.length > 20;
    return Semantics(
      header: true,
      child: KoreanText(
        label,
        style: f2Text(
          long ? F2Tokens.typeTitle : F2Tokens.typeHero,
          weight: FontWeight.w800,
          height: long ? 1.22 : height,
          tracking: -.04,
          numbers: true,
        ),
      ),
    );
  }
}

class _Progress extends StatelessWidget {
  const _Progress(this.summary, {required this.bar});

  final wire.Summary summary;
  final bool bar;

  @override
  Widget build(BuildContext context) {
    final fraction = summary.total == 0
        ? 0.0
        : (summary.done / summary.total).clamp(0.0, 1.0);
    final count = KoreanText(
      '${summary.done}/${summary.total}',
      semanticsLabel: '${summary.total}개 중 ${summary.done}개 끝남',
      style: f2Text(
        bar ? F2Tokens.numberProgress : F2Tokens.typeBody,
        color: bar ? F2Tokens.ink : F2Tokens.muted,
        weight: bar ? FontWeight.w800 : FontWeight.w700,
        tracking: bar ? -.02 : 0,
        numbers: true,
      ),
    );
    if (!bar) return count;
    return Row(
      spacing: 10,
      children: [
        count,
        Expanded(
          child: ExcludeSemantics(
            child: ClipRRect(
              borderRadius: f2Round,
              child: ColoredBox(
                color: F2Tokens.line,
                child: FractionallySizedBox(
                  widthFactor: fraction,
                  alignment: Alignment.centerLeft,
                  child: const SizedBox(
                    height: 4,
                    child: DecoratedBox(
                      decoration: BoxDecoration(
                        color: F2Tokens.ink,
                        borderRadius: f2Round,
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }
}

class _StopButton extends StatelessWidget {
  const _StopButton({
    required this.label,
    required this.sectionSpacing,
    this.onPressed,
  });

  final String label;
  final double sectionSpacing;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) => Align(
    alignment: Alignment.centerRight,
    child: OutlinedButton(
      style: OutlinedButton.styleFrom(
        minimumSize: const Size.square(f2TapSize),
        padding: EdgeInsets.symmetric(vertical: sectionSpacing),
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
            height: sectionSpacing > 0 ? 1.3 : 1.45,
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
