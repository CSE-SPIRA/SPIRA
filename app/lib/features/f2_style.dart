// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../f2_tokens.g.dart';
import '../korean_text.dart';

const f2Font = 'packages/spira_fonts/${F2Tokens.font}';
const f2TapSize = 44.0;
// The canon uses a 390 px frame with 1 px edges and 20 px body insets.
const f2LeadWidth = 390.0 - 2 - 2 * F2Tokens.space20;
const f2Tile = BorderRadius.all(Radius.circular(F2Tokens.radiusTile));
const f2Panel = BorderRadius.all(Radius.circular(F2Tokens.radiusPanel));
const f2Round = BorderRadius.all(Radius.circular(F2Tokens.radiusRound));

TextStyle f2Text(
  double size, {
  Color color = F2Tokens.ink,
  FontWeight weight = FontWeight.w500,
  double height = 1.45,
  double tracking = 0,
  bool numbers = false,
}) => TextStyle(
  fontFamily: f2Font,
  fontSize: size,
  fontWeight: weight,
  height: height,
  letterSpacing: size * tracking,
  color: color,
  fontFeatures: numbers ? const [FontFeature.tabularFigures()] : null,
);

const f2RaisedShadow = BoxShadow(
  color: Color(0x1A141210),
  offset: Offset(0, 12),
  blurRadius: 30,
);

ButtonStyle f2ButtonStyle({
  Color background = F2Tokens.surface,
  Color foreground = F2Tokens.ink,
  Color disabledBackground = F2Tokens.surfaceDisabled,
  Color disabledForeground = F2Tokens.muted,
  OutlinedBorder shape = const StadiumBorder(),
  EdgeInsets padding = const EdgeInsets.symmetric(horizontal: 14, vertical: 7),
  double fontSize = F2Tokens.typeSupport,
  BorderSide? side,
}) => TextButton.styleFrom(
  minimumSize: const Size.square(f2TapSize),
  padding: padding,
  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
  visualDensity: VisualDensity.standard,
  shape: shape,
  side: side,
  backgroundColor: background,
  foregroundColor: foreground,
  disabledBackgroundColor: disabledBackground,
  disabledForegroundColor: disabledForeground,
  textStyle: f2Text(fontSize, weight: FontWeight.w700),
);

ButtonStyle f2ActionStyle({bool primary = true}) => f2ButtonStyle(
  background: primary ? F2Tokens.ink : F2Tokens.surface,
  foreground: primary ? F2Tokens.paper : F2Tokens.ink,
  shape: const RoundedRectangleBorder(borderRadius: f2Tile),
  padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 13),
  fontSize: F2Tokens.typeBody,
);

class GoogleSignInButton extends StatelessWidget {
  const GoogleSignInButton({
    super.key,
    required this.onPressed,
    this.primary = false,
    this.singleLine = false,
  });

  // Google's Neutral Android button: https://developers.google.com/identity/branding-guidelines
  static const _background = Color(0xFFF2F2F2);
  static const _foreground = Color(0xFF1F1F1F);
  static const _logoAsset = 'assets/google/g-logo.png';
  static const _logoSize = 20.0;
  static const _edgePadding = 12.0;
  static const _logoGap = 10.0;
  static const _label = 'Google 계정으로 계속';
  static const _labelWeight = FontWeight.w500;
  static const _disabledOpacity = 0.38;

  final VoidCallback? onPressed;
  final bool primary;
  final bool singleLine;

  @override
  Widget build(BuildContext context) {
    final verticalPadding = primary ? 13.0 : 7.0;
    final fontSize = primary ? F2Tokens.typeBody : F2Tokens.typeSupport;
    final style =
        f2ButtonStyle(
          background: _background,
          foreground: _foreground,
          disabledBackground: _background,
          disabledForeground: _foreground,
          side: BorderSide.none,
          shape: primary
              ? const RoundedRectangleBorder(borderRadius: f2Tile)
              : const StadiumBorder(),
          padding: EdgeInsets.symmetric(
            horizontal: _edgePadding,
            vertical: verticalPadding,
          ),
        ).copyWith(
          textStyle: WidgetStatePropertyAll(
            f2Text(fontSize, weight: _labelWeight),
          ),
        );
    return Opacity(
      opacity: onPressed == null ? _disabledOpacity : 1,
      child: TextButton(
        onPressed: onPressed,
        style: style,
        child: Row(
          mainAxisSize: MainAxisSize.min,
          spacing: _logoGap,
          children: [
            Image.asset(
              _logoAsset,
              width: _logoSize,
              height: _logoSize,
              excludeFromSemantics: true,
            ),
            Flexible(
              child: singleLine
                  ? const FittedBox(
                      fit: BoxFit.scaleDown,
                      child: KoreanText(_label, maxLines: 1),
                    )
                  : const KoreanText(_label),
            ),
          ],
        ),
      ),
    );
  }
}

enum F2NoticeWeight { lead, body, support }

class F2Notice extends StatelessWidget {
  const F2Notice(
    this.text, {
    super.key,
    this.weight = F2NoticeWeight.support,
    this.error = false,
    this.action,
    this.detail,
  });

  final String? text;
  final F2NoticeWeight weight;
  final bool error;
  final Widget? action;
  final String? detail;

  @override
  Widget build(BuildContext context) {
    final (padding, spacing, style) = switch (weight) {
      F2NoticeWeight.lead => (
        const EdgeInsets.symmetric(horizontal: 16, vertical: 18),
        12.0,
        f2Text(
          F2Tokens.typeTitle,
          color: error ? F2Tokens.error : F2Tokens.ink,
          weight: FontWeight.w800,
          height: 1.28,
        ),
      ),
      F2NoticeWeight.body => (
        const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        8.0,
        f2Text(
          F2Tokens.typeBody,
          color: F2Tokens.error,
          weight: FontWeight.w700,
        ),
      ),
      F2NoticeWeight.support => (
        const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        8.0,
        f2Text(
          F2Tokens.typeSupport,
          color: error ? F2Tokens.error : F2Tokens.inkSoft,
          weight: FontWeight.w600,
        ),
      ),
    };
    return Container(
      padding: padding,
      decoration: BoxDecoration(
        color: error || weight != F2NoticeWeight.support
            ? F2Tokens.errorSoft
            : F2Tokens.surface,
        borderRadius: f2Tile,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: spacing,
        children: [
          if (text case final message?)
            Semantics(
              liveRegion: true,
              child: detail == null
                  ? KoreanText(message, style: style)
                  : KoreanText.rich(
                      TextSpan(
                        children: [
                          TextSpan(text: message),
                          TextSpan(
                            text: ' $detail',
                            style: const TextStyle(fontWeight: FontWeight.w500),
                          ),
                        ],
                      ),
                      style: style.copyWith(color: F2Tokens.ink),
                    ),
            ),
          ?action,
        ],
      ),
    );
  }
}

const reviewInk = Color(0xFF90361D);
const reviewOrange = Color(0xFFB63213);
const reviewPaper = Color(0xFFFFFCF7);
const reviewLine = Color(0xFFE5D6C6);
const reviewPeach = Color(0xFFF8E2CD);

class ReceiptRule extends StatelessWidget {
  const ReceiptRule({super.key});

  @override
  Widget build(BuildContext context) => const SizedBox(
    width: double.infinity,
    height: 1,
    child: CustomPaint(painter: _ReceiptDashes()),
  );
}

class _ReceiptDashes extends CustomPainter {
  const _ReceiptDashes();

  @override
  void paint(Canvas canvas, Size size) {
    final ink = Paint()..color = const Color(0xFFD7BEA5);
    for (var x = 0.0; x < size.width; x += 7) {
      canvas.drawRect(
        Rect.fromLTRB(x, 0, (x + 4).clamp(x, size.width), 1),
        ink,
      );
    }
  }

  @override
  bool shouldRepaint(_ReceiptDashes oldDelegate) => false;
}

class ReceiptEdge extends CustomClipper<Path> {
  const ReceiptEdge({this.radius = 8});

  final double radius;

  @override
  Path getClip(Size size) {
    final shape = Path()
      ..addRRect(
        RRect.fromRectAndCorners(
          Offset.zero & size,
          topLeft: Radius.circular(radius),
          topRight: Radius.circular(radius),
        ),
      );
    for (var x = 4.0; x < size.width; x += 8) {
      shape.addOval(
        Rect.fromCircle(center: Offset(x, size.height), radius: 2.7),
      );
    }
    return shape..fillType = PathFillType.evenOdd;
  }

  @override
  bool shouldReclip(ReceiptEdge oldClipper) => radius != oldClipper.radius;
}
