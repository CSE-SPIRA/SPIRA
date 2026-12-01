// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../design_tokens.g.dart';
import '../f2_tokens.g.dart';
import '../korean_text.dart';
import 'f2_style.dart';
import 'labels.dart';

class SpiraMark extends StatelessWidget {
  const SpiraMark({super.key, this.large = false, this.f2 = false});

  final bool large;
  final bool f2;

  @override
  Widget build(BuildContext context) {
    if (f2 && large) {
      return Row(
        mainAxisSize: MainAxisSize.min,
        spacing: 10,
        children: [
          const CustomPaint(
            size: Size(44, 48),
            painter: _SpiraLogoPainter(f2: true),
          ),
          Flexible(
            child: KoreanText(
              'SPIRA',
              maxLines: 1,
              style: f2Text(
                F2Tokens.typeHero,
                weight: FontWeight.w800,
                tracking: .04,
                numbers: true,
              ),
            ),
          ),
        ],
      );
    }
    final wordmarkSize = large ? DesignTokens.size34 : DesignTokens.size22;
    final markScale = wordmarkSize / DesignTokens.size22;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        CustomPaint(
          size: Size.square(26 * markScale),
          painter: const _SpiraLogoPainter(),
        ),
        SizedBox(width: 13 * markScale),
        KoreanText(
          'SPIRA',
          maxLines: 1,
          style: TextStyle(
            color: DesignTokens.green,
            fontSize: wordmarkSize,
            fontWeight: FontWeight.w700,
            letterSpacing: wordmarkSize * 0.16,
          ),
        ),
      ],
    );
  }
}

class _SpiraLogoPainter extends CustomPainter {
  const _SpiraLogoPainter({this.f2 = false});

  final bool f2;

  @override
  void paint(Canvas canvas, Size size) {
    // Coordinates are measured on the 460 × 460 CSE-SPIRA organisation avatar.
    canvas.save();
    if (f2) {
      canvas.scale(size.height / 330);
      canvas.translate(-80, -50);
    } else {
      canvas.scale(size.shortestSide / 460);
    }

    final roof = Path()
      ..moveTo(101.5, 248.5)
      ..lineTo(230, 152.5)
      ..lineTo(357.5, 248.5);
    canvas.drawPath(
      roof,
      Paint()
        ..color = const Color(0xFF1F2328)
        ..style = PaintingStyle.stroke
        ..strokeWidth = 27
        ..strokeCap = StrokeCap.round
        ..strokeJoin = StrokeJoin.round,
    );

    final brown = Paint()..color = const Color(0xFFA8743F);
    canvas.drawCircle(const Offset(230, 82), 23, brown);
    canvas.drawRRect(
      RRect.fromRectAndRadius(
        const Rect.fromLTRB(157, 262, 303, 367),
        const Radius.circular(10),
      ),
      brown,
    );
    canvas.drawRect(
      const Rect.fromLTRB(216, 262, 244, 367),
      Paint()..color = const Color(0xFF865C32),
    );
    canvas.restore();
  }

  @override
  bool shouldRepaint(_SpiraLogoPainter oldDelegate) => f2 != oldDelegate.f2;
}

class SpiraTopBar extends StatelessWidget implements PreferredSizeWidget {
  const SpiraTopBar({
    super.key,
    this.showFixtureLabel = false,
    this.onEnterToken,
    this.f2 = false,
    this.background = F2Tokens.paper,
  });

  final bool showFixtureLabel;
  final VoidCallback? onEnterToken;
  final Color background;
  final bool f2;

  @override
  Size get preferredSize => const Size.fromHeight(kToolbarHeight);

  @override
  Widget build(BuildContext context) => f2
      ? _buildF2(context)
      : AppBar(
          automaticallyImplyLeading: false,
          excludeHeaderSemantics: true,
          scrolledUnderElevation: 0,
          titleSpacing: DesignTokens.space12,
          title: Row(
            children: [
              Expanded(
                child: showFixtureLabel
                    ? KoreanText(
                        fixturePreviewLabel,
                        style: Theme.of(context).textTheme.bodySmall,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                      )
                    : const SizedBox.shrink(),
              ),
              Semantics(header: true, child: const SpiraMark()),
              Expanded(
                child: Align(
                  alignment: Alignment.centerRight,
                  child: onEnterToken == null
                      ? null
                      : IconButton(
                          tooltip: '서버 접속 토큰 입력',
                          onPressed: onEnterToken,
                          icon: const Icon(Icons.key),
                        ),
                ),
              ),
            ],
          ),
        );

  Widget _buildF2(BuildContext context) => AppBar(
    automaticallyImplyLeading: false,
    excludeHeaderSemantics: true,
    scrolledUnderElevation: 0,
    backgroundColor: background,
    foregroundColor: F2Tokens.ink,
    titleSpacing: F2Tokens.space20,
    title: Padding(
      padding: const EdgeInsets.only(top: 10),
      child: Row(
        spacing: F2Tokens.space8,
        children: [
          Semantics(
            header: true,
            child: Row(
              spacing: 7,
              children: [
                const CustomPaint(
                  size: Size(24, 26),
                  painter: _SpiraLogoPainter(f2: true),
                ),
                KoreanText(
                  'SPIRA',
                  style: f2Text(
                    F2Tokens.typeBody,
                    weight: FontWeight.w800,
                    tracking: .08,
                    numbers: true,
                  ),
                ),
              ],
            ),
          ),
          if (showFixtureLabel)
            Flexible(
              child: DecoratedBox(
                decoration: const BoxDecoration(
                  color: F2Tokens.surface,
                  borderRadius: f2Round,
                ),
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 9,
                    vertical: 3,
                  ),
                  child: KoreanText(
                    fixturePreviewLabel,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: f2Text(
                      F2Tokens.typeAside,
                      color: F2Tokens.muted,
                      weight: FontWeight.w600,
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    ),
    actions: [
      if (onEnterToken != null)
        IconButton(
          tooltip: '서버 접속 토큰 입력',
          onPressed: onEnterToken,
          icon: const Icon(Icons.key),
        ),
    ],
  );
}
