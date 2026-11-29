// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../f2_tokens.g.dart';

const f2Font = 'packages/spira_fonts/${F2Tokens.font}';
const f2TapSize = 44.0;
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
