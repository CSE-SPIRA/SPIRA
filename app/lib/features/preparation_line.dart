import 'dart:math' as math;

// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../contracts.dart' as wire;
import '../f2_tokens.g.dart';
import '../korean_text.dart';
import 'f2_style.dart';
import 'labels.dart';

class PreparationLine extends StatelessWidget {
  const PreparationLine({
    super.key,
    required this.card,
    required this.line,
    required this.tiled,
    required this.echoed,
    required this.pending,
    required this.canSwitch,
    this.onToggle,
    this.targetDevices,
    this.action,
    this.current,
  });

  final wire.Card card;
  final wire.LineElement line;
  final bool tiled;
  final bool echoed;
  final bool pending;
  final bool canSwitch;
  final VoidCallback? onToggle;
  final String? targetDevices;
  final Widget? action;

  /// Marks the line in the "now" colour: the line of the house's latest step. Without it, a running line is.
  final bool? current;

  @override
  Widget build(BuildContext context) {
    final outcome = endLabel(line.endState);
    final state = line.state;
    final running = current ?? state == wire.LineState.RUNNING;
    final failure = switch (state) {
      wire.LineState.FAILED ||
      wire.LineState.UNKNOWN ||
      wire.LineState.BLOCKED => true,
      _ => false,
    };
    final changed = state == wire.LineState.USER_CHANGED;
    final off = state == wire.LineState.OFF;
    final cancelled =
        state == wire.LineState.STOPPED || state == wire.LineState.CANCELLED;
    final dropped = state == wire.LineState.DROPPED;
    final (titleColor, titleWeight) = switch (state) {
      _ when echoed => (F2Tokens.inkSoft, FontWeight.w500),
      _ when running => (F2Tokens.ink, FontWeight.w800),
      wire.LineState.DONE => (F2Tokens.inkSoft, FontWeight.w600),
      _ when off || cancelled => (F2Tokens.muted, FontWeight.w500),
      _ when dropped => (F2Tokens.muted, FontWeight.w400),
      _ => (F2Tokens.ink, FontWeight.w700),
    };
    final statusColor = running
        ? F2Tokens.nowInk
        : failure
        ? F2Tokens.error
        : off
        ? F2Tokens.muted
        : F2Tokens.inkSoft;
    final noteColor = failure
        ? F2Tokens.error
        : changed
        ? F2Tokens.inkSoft
        : F2Tokens.muted;
    final (background, border) = switch (state) {
      _ when pending => (F2Tokens.paper, BorderSide.none),
      _ when running => (F2Tokens.nowSoft, BorderSide.none),
      _ when failure => (
        F2Tokens.errorSoft,
        const BorderSide(color: F2Tokens.lineStrong),
      ),
      _ when off => (
        Colors.transparent,
        const BorderSide(color: F2Tokens.lineStrong),
      ),
      _ when tiled || changed => (
        F2Tokens.surface,
        const BorderSide(color: Colors.transparent),
      ),
      _ => (Colors.transparent, const BorderSide(color: Colors.transparent)),
    };
    final ended = cancelled || dropped;
    final showOn = line.state != wire.LineState.OFF;
    return CustomPaint(
      foregroundPainter: pending
          ? const _DashBorder(f2Tile, F2Tokens.controlIdle, 1.5)
          : null,
      child: Container(
        padding: EdgeInsets.fromLTRB(
          12,
          running
              ? 12
              : tiled
              ? 11
              : 10,
          tiled || running ? 12 : 10,
          running
              ? 12
              : tiled
              ? 11
              : 10,
        ),
        decoration: BoxDecoration(
          color: background,
          borderRadius: ended ? null : f2Tile,
          border: ended
              ? const Border(bottom: BorderSide(color: F2Tokens.line))
              : Border.fromBorderSide(border),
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
                    ?lineTimingText(
                      line,
                      card,
                      echoed: echoed,
                      highlighted: running,
                    ),
                    KoreanText(
                      normalizeKelvin(line.text),
                      style:
                          f2Text(
                            echoed ? F2Tokens.typeSupport : F2Tokens.typeBody,
                            color: titleColor,
                            weight: titleWeight,
                            height: echoed ? 1.45 : 1.35,
                            tracking: -.02,
                          ).copyWith(
                            decoration: cancelled
                                ? TextDecoration.lineThrough
                                : null,
                          ),
                    ),
                    if (targetDevices case final targets?)
                      KoreanText.rich(
                        TextSpan(
                          children: [
                            const TextSpan(
                              text: '대상 기기',
                              style: TextStyle(fontWeight: FontWeight.w800),
                            ),
                            TextSpan(text: ' $targets'),
                          ],
                        ),
                        style: f2Text(F2Tokens.typeSupport, color: noteColor),
                      ),
                    if (outcome != null)
                      Padding(
                        padding: const EdgeInsets.only(top: 1),
                        child: KoreanText(
                          outcome,
                          style: f2Text(
                            F2Tokens.typeSupport,
                            color:
                                line.endState == wire.EndState.RESTORE_FAILED ||
                                    line.endState == wire.EndState.WITHHELD
                                ? F2Tokens.error
                                : F2Tokens.inkSoft,
                            weight: FontWeight.w600,
                          ),
                        ),
                      ),
                    if (line.note case final note?
                        when note.isNotEmpty && note != outcome)
                      KoreanText(
                        note,
                        style: f2Text(
                          F2Tokens.typeSupport,
                          color: noteColor,
                          weight: failure || changed
                              ? FontWeight.w600
                              : FontWeight.w500,
                        ),
                      ),
                  ],
                ),
              ),
              ConstrainedBox(
                constraints: BoxConstraints(
                  maxWidth: math.max(f2TapSize, constraints.maxWidth * .45),
                ),
                child: Stack(
                  alignment: Alignment.bottomRight,
                  children: [
                    Column(
                      mainAxisSize: MainAxisSize.min,
                      crossAxisAlignment: CrossAxisAlignment.end,
                      spacing: 6,
                      children: [
                        F2LineStatus(state, color: statusColor),
                        if (pending && action == null) const _PendingBadge(),
                        ?action,
                        if (canSwitch)
                          const SizedBox(width: f2TapSize, height: 24),
                      ],
                    ),
                    if (canSwitch)
                      F2LineSwitch(
                        label: '${line.text} ${showOn ? '끄기' : '켜기'}',
                        value: pending ? !showOn : showOn,
                        running: running,
                        onChanged: pending ? null : onToggle,
                      ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

Widget? lineTimingText(
  wire.LineElement line,
  wire.Card card, {
  bool echoed = false,
  bool? highlighted,
}) {
  final time = line.when?.time;
  final relation = lineRelationLabel(line, card);
  final label = time == null ? relation : seoulDateTime(time);
  if (label == null) return null;

  final running = highlighted ?? line.state == wire.LineState.RUNNING;
  final style = f2Text(
    F2Tokens.typeSupport,
    color: running || echoed ? F2Tokens.nowInk : F2Tokens.muted,
    weight: echoed
        ? FontWeight.w800
        : running
        ? FontWeight.w700
        : FontWeight.w600,
    tracking: -.01,
    numbers: true,
  );
  if (time == null || relation == null) return KoreanText(label, style: style);

  return KoreanText.rich(
    TextSpan(
      children: [
        TextSpan(
          text: label,
          style: TextStyle(color: style.color, fontWeight: FontWeight.w800),
        ),
        TextSpan(text: ' $relation'),
      ],
    ),
    style: style.copyWith(color: F2Tokens.muted, fontWeight: FontWeight.w500),
  );
}

class _PendingBadge extends StatelessWidget {
  const _PendingBadge();

  @override
  Widget build(BuildContext context) => Semantics(
    liveRegion: true,
    child: CustomPaint(
      foregroundPainter: const _DashBorder(f2Round, F2Tokens.ink, 1.25),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
        child: KoreanText(
          '요청함',
          style: f2Text(
            F2Tokens.typeAside,
            weight: FontWeight.w800,
            tracking: -.01,
          ),
        ),
      ),
    ),
  );
}

class F2LineSwitch extends StatelessWidget {
  const F2LineSwitch({
    super.key,
    required this.label,
    required this.value,
    required this.running,
    required this.onChanged,
  });

  final String label;
  final bool value;
  final bool running;
  final VoidCallback? onChanged;

  @override
  Widget build(BuildContext context) {
    const trackWidth = 36.0;
    const trackInset = 2.0;
    final toggle = onChanged;
    final disabled = toggle == null;
    final track = disabled
        ? Colors.transparent
        : value
        ? (running ? F2Tokens.now : F2Tokens.ink)
        : F2Tokens.switchOff;
    final control = CustomPaint(
      foregroundPainter: disabled
          ? const _DashBorder(f2Round, F2Tokens.controlIdle, 1.5)
          : null,
      child: Container(
        width: trackWidth,
        height: 20,
        alignment: value ? Alignment.centerRight : Alignment.centerLeft,
        padding: EdgeInsets.symmetric(horizontal: disabled ? 3 : trackInset),
        decoration: BoxDecoration(color: track, borderRadius: f2Round),
        child: SizedBox.square(
          dimension: disabled ? 14 : 16,
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: disabled ? F2Tokens.controlIdle : F2Tokens.paper,
              shape: BoxShape.circle,
              boxShadow: disabled
                  ? null
                  : const [
                      BoxShadow(
                        color: Color(0x38141210),
                        offset: Offset(0, 1),
                        blurRadius: 2,
                      ),
                    ],
            ),
          ),
        ),
      ),
    );
    return Semantics(
      label: label,
      toggled: value,
      enabled: !disabled,
      onTap: toggle,
      child: ExcludeSemantics(
        child: SizedBox.square(
          dimension: f2TapSize,
          child: GestureDetector(
            excludeFromSemantics: true,
            onHorizontalDragEnd: toggle == null
                ? null
                : (details) {
                    final on =
                        details.localPosition.dx >
                        f2TapSize - trackInset - trackWidth / 2;
                    if (on != value) toggle();
                  },
            child: Material(
              type: MaterialType.transparency,
              child: InkWell(
                onTap: toggle,
                borderRadius: f2Round,
                focusColor: F2Tokens.nowHalo,
                child: Align(
                  alignment: Alignment.bottomRight,
                  child: Padding(
                    padding: const EdgeInsets.only(
                      right: trackInset,
                      bottom: trackInset,
                    ),
                    child: control,
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class F2LineStatus extends StatelessWidget {
  const F2LineStatus(this.state, {super.key, required this.color});

  final wire.LineState state;
  final Color color;

  @override
  Widget build(BuildContext context) {
    final changed = state == wire.LineState.USER_CHANGED;
    final emphasis = switch (state) {
      wire.LineState.RUNNING ||
      wire.LineState.FAILED ||
      wire.LineState.UNKNOWN ||
      wire.LineState.BLOCKED => FontWeight.w800,
      _ => FontWeight.w700,
    };
    return Container(
      padding: changed ? const EdgeInsets.fromLTRB(6, 2, 8, 2) : null,
      decoration: changed
          ? const BoxDecoration(color: F2Tokens.person, borderRadius: f2Round)
          : null,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        spacing: 5,
        children: [
          CustomPaint(
            size: Size.square(changed ? 12 : 15),
            painter: _StatusMark(state),
          ),
          Flexible(
            child: KoreanText(
              lineLabel(state),
              style: f2Text(
                changed ? F2Tokens.typeAside : F2Tokens.typeSupport,
                color: changed ? F2Tokens.paper : color,
                weight: emphasis,
                tracking: -.015,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _StatusMark extends CustomPainter {
  const _StatusMark(this.state);

  final wire.LineState state;

  @override
  void paint(Canvas canvas, Size size) {
    final center = size.center(Offset.zero);
    final stroke = Paint()
      ..color = F2Tokens.muted
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.6
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    final fill = Paint()..color = F2Tokens.ink;
    switch (state) {
      case wire.LineState.SCHEDULED:
        canvas.drawCircle(center, 5.8, stroke);
        canvas.drawPath(
          Path()
            ..moveTo(7.5, 4.3)
            ..lineTo(7.5, 7.5)
            ..lineTo(9.7, 9),
          stroke,
        );
      case wire.LineState.HELD:
        const _DashBorder(
          BorderRadius.all(Radius.circular(3.2)),
          F2Tokens.muted,
          1.6,
        ).paint(canvas, size);
      case wire.LineState.RUNNING:
        canvas.drawCircle(center, 8, fill..color = F2Tokens.nowHalo);
        canvas.drawCircle(center, 5, fill..color = F2Tokens.now);
      case wire.LineState.DONE:
        canvas.drawCircle(center, 7.5, fill);
        canvas.drawPath(
          Path()
            ..moveTo(4, 7.5)
            ..lineTo(6.5, 10)
            ..lineTo(11, 5.5),
          stroke..color = F2Tokens.paper,
        );
      case wire.LineState.PARTIAL:
        stroke.color = F2Tokens.ink;
        canvas.drawCircle(center, 6.7, stroke);
        canvas.drawArc(
          Rect.fromCircle(center: center, radius: 6.6),
          math.pi / 2,
          math.pi,
          false,
          fill,
        );
      case wire.LineState.FAILED:
        canvas.drawPath(
          Path()
            ..moveTo(7.5, 3.5)
            ..lineTo(12, 11.5)
            ..lineTo(3, 11.5)
            ..close(),
          fill..color = F2Tokens.error,
        );
      case wire.LineState.UNKNOWN:
        canvas.drawCircle(center, 6.7, stroke..color = F2Tokens.error);
        canvas.drawPath(
          Path()
            ..moveTo(5.3, 5.6)
            ..quadraticBezierTo(7.5, 2.3, 9.4, 5)
            ..quadraticBezierTo(10.3, 6.3, 8, 7.8)
            ..lineTo(7.5, 8.7),
          stroke,
        );
        canvas.drawCircle(
          const Offset(7.5, 10.9),
          .75,
          fill..color = F2Tokens.error,
        );
      case wire.LineState.BLOCKED:
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(.8, .8, 13.4, 13.4),
            const Radius.circular(2.2),
          ),
          stroke..color = F2Tokens.error,
        );
        canvas.drawLine(const Offset(7.5, 4), const Offset(7.5, 8.5), stroke);
        canvas.drawCircle(
          const Offset(7.5, 11),
          .8,
          fill..color = F2Tokens.error,
        );
      case wire.LineState.USER_CHANGED:
        fill.color = F2Tokens.paper;
        canvas.drawCircle(const Offset(6, 3.2), 2.25, fill);
        const top = Radius.circular(5);
        canvas.drawRRect(
          RRect.fromLTRBAndCorners(
            1.5,
            6.9,
            10.5,
            11.4,
            topLeft: top,
            topRight: top,
          ),
          fill,
        );
      case wire.LineState.OFF:
        canvas.drawCircle(center, 6.7, stroke);
        canvas.drawLine(
          const Offset(3.6, 11.4),
          const Offset(11.4, 3.6),
          stroke,
        );
      case wire.LineState.STOPPED:
        canvas.drawRect(
          const Rect.fromLTWH(4, 4, 7, 7),
          fill..color = F2Tokens.muted,
        );
      case wire.LineState.CANCELLED:
        canvas.drawLine(
          const Offset(4.5, 4.5),
          const Offset(10.5, 10.5),
          stroke,
        );
        canvas.drawLine(
          const Offset(4.5, 10.5),
          const Offset(10.5, 4.5),
          stroke,
        );
      case wire.LineState.DROPPED:
        canvas.drawLine(const Offset(3, 7.5), const Offset(12, 7.5), stroke);
    }
  }

  @override
  bool shouldRepaint(_StatusMark oldDelegate) => state != oldDelegate.state;
}

class _DashBorder extends CustomPainter {
  const _DashBorder(this.radius, this.color, this.width);

  final BorderRadius radius;
  final Color color;
  final double width;

  @override
  void paint(Canvas canvas, Size size) {
    final outline = radius.toRRect(Offset.zero & size).deflate(width / 2);
    final path = Path()..addRRect(outline);
    final paint = Paint()
      ..color = color
      ..strokeWidth = width
      ..style = PaintingStyle.stroke;
    for (final metric in path.computeMetrics()) {
      for (var start = 0.0; start < metric.length; start += 6) {
        canvas.drawPath(
          metric.extractPath(start, math.min(start + 4, metric.length)),
          paint,
        );
      }
    }
  }

  @override
  bool shouldRepaint(_DashBorder oldDelegate) =>
      radius != oldDelegate.radius ||
      color != oldDelegate.color ||
      width != oldDelegate.width;
}
