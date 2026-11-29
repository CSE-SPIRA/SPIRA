// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../f2_tokens.g.dart';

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
