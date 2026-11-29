// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../f2_tokens.g.dart';
import '../korean_text.dart';
import 'f2_style.dart';
import 'house_plan.dart';

class DemoDeviceRoom extends StatelessWidget {
  const DemoDeviceRoom(
    this.room,
    this.devices, {
    super.key,
    this.showDelegation = false,
  });

  final String room;
  final bool showDelegation;
  final List<DemoPlanDevice> devices;

  @override
  Widget build(BuildContext context) {
    final art = switch (room) {
      '현관' => 'entrance',
      '거실' => 'living_room',
      '주방' => 'kitchen',
      '다용도실' => 'utility',
      _ => null,
    };
    return Container(
      key: ValueKey('device-room-$room'),
      margin: const EdgeInsets.only(top: 14),
      padding: const EdgeInsets.only(top: 14),
      decoration: const BoxDecoration(
        border: Border(top: BorderSide(color: F2Tokens.line)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 6,
        children: [
          Padding(
            padding: const EdgeInsets.only(bottom: 2),
            child: Row(
              spacing: 8,
              children: [
                if (art != null) PlanArt('room-$art', width: 34, height: 18),
                KoreanText(
                  room,
                  style: f2Text(F2Tokens.typeBody, weight: FontWeight.w800),
                ),
              ],
            ),
          ),
          for (final entry in devices)
            _DemoDeviceRow(
              key: ValueKey('sample-device-${entry.device.id}'),
              entry: entry,
              showDelegation: showDelegation,
            ),
        ],
      ),
    );
  }
}

class _DemoDeviceRow extends StatelessWidget {
  const _DemoDeviceRow({
    super.key,
    required this.entry,
    required this.showDelegation,
  });

  final DemoPlanDevice entry;
  final bool showDelegation;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
    decoration: const BoxDecoration(
      color: F2Tokens.surface,
      borderRadius: f2Tile,
    ),
    child: Row(
      spacing: 8,
      children: [
        DecoratedBox(
          decoration: const BoxDecoration(
            color: F2Tokens.paper,
            borderRadius: f2Tile,
          ),
          child: Padding(
            padding: const EdgeInsets.all(4),
            child: PlanArt(
              'device-${entry.device.type}',
              width: 20,
              height: 20,
            ),
          ),
        ),
        Expanded(
          child: KoreanText(
            demoDeviceName(entry),
            style: f2Text(F2Tokens.typeBody, weight: FontWeight.w700),
          ),
        ),
        if (showDelegation)
          Semantics(
            label: '${demoDeviceName(entry)} 맡기기',
            child: const Switch(value: false, onChanged: null),
          ),
        if (entry.never.isNotEmpty)
          Expanded(
            child: KoreanText(
              "${entry.never.map(_commandName).join('·')} 안 맡김",
              textAlign: TextAlign.end,
              style: f2Text(F2Tokens.typeSupport, color: F2Tokens.muted),
            ),
          ),
      ],
    ),
  );

  static String _commandName(String command) => switch (command) {
    'purchase' => '구매',
    'heat' => '가열',
    'start' => '시작',
    _ => command,
  };
}
