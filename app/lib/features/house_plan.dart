import 'dart:convert';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../contracts.dart' as wire;
import '../design_vocabulary.g.dart';
import '../f2_tokens.g.dart';
import '../korean_text.dart';
import 'f2_style.dart';

const demoHomePlanAsset = 'assets/demo-home-plan.json';

typedef DemoPlanDevice = ({
  wire.Device device,
  String? label,
  List<String> never,
});

typedef DemoHomePlan = ({
  Map<String?, List<DemoPlanDevice>> rooms,
  Set<String> householdTypes,
});

Future<DemoHomePlan> readDemoHomePlan(AssetBundle bundle) async {
  final json = await bundle.loadString(demoHomePlanAsset);
  final plan = jsonDecode(json) as Map<String, dynamic>;
  final rows = (plan['devices'] as List).cast<Map<String, dynamic>>();
  final rooms = <String?, List<DemoPlanDevice>>{};
  for (final row in rows) {
    final device = wire.Device.fromJson(row);
    (rooms[device.room] ??= []).add((
      device: device,
      label: row['label'] as String?,
      never: (row['never'] as List<dynamic>? ?? const []).cast<String>(),
    ));
  }
  return (
    rooms: rooms,
    householdTypes: (plan['household_types'] as List).cast<String>().toSet(),
  );
}

String demoDeviceName(DemoPlanDevice entry) =>
    entry.label ??
    deviceNames[entry.device.type] ??
    switch (entry.device.type) {
      'washer' => '세탁기',
      'dishwasher' => '식기세척기',
      'rice_cooker' => '밥솥',
      _ => '기기',
    };

class HousePlan extends StatefulWidget {
  const HousePlan({
    super.key,
    required this.targets,
    required this.outlined,
    this.inventory,
    this.showOtherDevicesAsDots = false,
    this.excluded = const {},
    this.onDeviceTap,
  });

  final Set<String> targets;
  final bool outlined;
  final Map<String?, List<DemoPlanDevice>>? inventory;
  final bool showOtherDevicesAsDots;

  /// Device IDs drawn as left out of SPIRA. Display only for now.
  final Set<String> excluded;

  /// Makes each device pin tappable when supplied.
  final ValueChanged<String>? onDeviceTap;

  @override
  State<HousePlan> createState() => _HousePlanState();
}

class _HousePlanState extends State<HousePlan> {
  late final _demoPlan = readDemoHomePlan(DefaultAssetBundle.of(context));

  @override
  Widget build(BuildContext context) {
    if (widget.inventory case final inventory?) return _plan(inventory);
    return FutureBuilder(
      future: _demoPlan,
      builder: (context, snapshot) => snapshot.data == null
          ? const SizedBox.shrink()
          : _plan(snapshot.data!.rooms),
    );
  }

  Widget _plan(Map<String?, List<DemoPlanDevice>> inventory) {
    if (inventory.isEmpty) return const SizedBox.shrink();
    final firstRooms = [
      roomNames['entrance']!,
      roomNames['living_room']!,
      roomNames['kitchen']!,
    ];
    final rooms = [
      ...firstRooms.where(inventory.containsKey),
      ...inventory.keys.where(
        (room) => room != null && !firstRooms.contains(room),
      ),
      if (inventory.containsKey(null)) null,
    ];
    final split = rooms.length < 4 ? rooms.length : (rooms.length + 1) ~/ 2;
    final rows = [
      rooms.take(split).toList(),
      if (split < rooms.length) rooms.skip(split).toList(),
    ];
    final standardThree = rooms.length == 3 && rooms.every(firstRooms.contains);
    final wideRooms = widget.showOtherDevicesAsDots
        ? {roomNames['living_room'], roomNames['kitchen']}
        : inventory.keys.where((room) => inventory[room]!.length > 2).toSet();
    final weights = [
      for (final row in rows)
        [
          for (final room in row)
            rows.length > 1 && wideRooms.contains(room) ? 3.0 : 1.0,
        ],
    ];
    final columns = weights.map(_sum).reduce((a, b) => a > b ? a : b);
    return Semantics(
      container: true,
      label: '우리 집 평면',
      child: LayoutBuilder(
        builder: (context, constraints) => Column(
          spacing: 6,
          children: [
            for (final (index, row) in rows.indexed)
              _buildRow(
                row,
                weights[index],
                columns,
                inventory,
                constraints.maxWidth,
                standardThree: standardThree,
              ),
          ],
        ),
      ),
    );
  }

  Widget _buildRow(
    List<String?> rooms,
    List<double> weights,
    double columns,
    Map<String?, List<DemoPlanDevice>> inventory,
    double width, {
    required bool standardThree,
  }) {
    // In the two-row plan the first largest room absorbs any unused columns.
    final largest = weights.indexOf(weights.reduce((a, b) => a > b ? a : b));
    final extra = columns - _sum(weights);
    const gap = 6.0;
    final unit = (width - (columns - 1) * gap) / columns;
    final List<double> widths;
    if (standardThree) {
      final available = width - 2 * gap;
      final entrance = (available * .42 / 2.57).clamp(48.0, available);
      final living = (available - entrance) / 2.15;
      widths = [entrance, living, available - entrance - living];
    } else {
      widths = [
        for (final (index, weight) in weights.indexed)
          (weight + (index == largest ? extra : 0)) * (unit + gap) - gap,
      ];
    }
    return IntrinsicHeight(
      child: Row(
        spacing: gap,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final (index, room) in rooms.indexed)
            SizedBox(
              width: widths[index],
              child: _Room(
                room: room,
                devices: inventory[room]!,
                targets: widget.targets,
                outlined: widget.outlined,
                showOtherDevicesAsDots: widget.showOtherDevicesAsDots,
                excluded: widget.excluded,
                onDeviceTap: widget.onDeviceTap,
              ),
            ),
        ],
      ),
    );
  }

  double _sum(List<double> values) => values.fold(0, (a, b) => a + b);
}

class _Room extends StatelessWidget {
  const _Room({
    required this.room,
    required this.devices,
    required this.targets,
    required this.outlined,
    required this.showOtherDevicesAsDots,
    required this.excluded,
    required this.onDeviceTap,
  });

  final String? room;
  final List<DemoPlanDevice> devices;
  final Set<String> targets;
  final bool outlined;
  final bool showOtherDevicesAsDots;
  final Set<String> excluded;
  final ValueChanged<String>? onDeviceTap;

  @override
  Widget build(BuildContext context) {
    final lit =
        room != null &&
        devices.any((entry) => targets.contains(entry.device.id));
    final pins = showOtherDevicesAsDots
        ? devices.where((entry) => targets.contains(entry.device.id)).toList()
        : devices;
    final otherDeviceCount = devices.length - pins.length;
    const dotSize = 6.0;
    final art = switch (room) {
      '현관' => 'entrance',
      '거실' => lit ? 'living_room-lit' : 'living_room',
      '주방' => 'kitchen',
      '다용도실' => 'utility',
      _ => null,
    };
    final border = lit
        ? const BorderSide(color: F2Tokens.now, width: 1.5)
        : outlined
        ? const BorderSide(color: F2Tokens.lineStrong)
        : BorderSide.none;
    return Container(
      key: ValueKey(('plan-room', room, lit)),
      constraints: const BoxConstraints(minHeight: 82),
      decoration: BoxDecoration(
        color: lit
            ? F2Tokens.nowSoft
            : outlined
            ? null
            : F2Tokens.surface,
        borderRadius: f2Tile,
        border: Border.fromBorderSide(border),
      ),
      padding: const EdgeInsets.fromLTRB(7, 9, 7, 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            height: 16,
            child: art == null
                ? null
                : Opacity(
                    opacity: .78,
                    child: PlanArt('room-$art', width: 32, height: 16),
                  ),
          ),
          const SizedBox(height: 5),
          KoreanText(
            room ?? '방 미지정',
            style: f2Text(
              F2Tokens.typeAside,
              color: lit ? F2Tokens.nowInk : F2Tokens.muted,
              weight: lit ? FontWeight.w800 : FontWeight.w700,
              tracking: -.015,
            ),
          ),
          const Spacer(),
          Padding(
            padding: const EdgeInsets.only(top: 7),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: F2Tokens.space4,
              children: [
                if (pins.isNotEmpty)
                  Wrap(
                    spacing: F2Tokens.space4,
                    runSpacing: F2Tokens.space4,
                    children: [
                      for (final entry in pins)
                        _DevicePin(
                          entry,
                          target: targets.contains(entry.device.id),
                          excluded: excluded.contains(entry.device.id),
                          onTap: onDeviceTap == null
                              ? null
                              : () => onDeviceTap!(entry.device.id),
                        ),
                    ],
                  ),
                if (otherDeviceCount > 0)
                  Semantics(
                    container: true,
                    label: '다른 기기 $otherDeviceCount대',
                    child: Wrap(
                      spacing: F2Tokens.space4,
                      runSpacing: F2Tokens.space4,
                      children: List.filled(
                        otherDeviceCount,
                        const SizedBox.square(
                          dimension: dotSize,
                          child: DecoratedBox(
                            decoration: BoxDecoration(
                              color: F2Tokens.lineStrong,
                              shape: BoxShape.circle,
                            ),
                          ),
                        ),
                      ),
                    ),
                  )
                else if (showOtherDevicesAsDots)
                  // Keep room for the first dot row as the inventory changes.
                  const SizedBox(height: dotSize),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _DevicePin extends StatelessWidget {
  const _DevicePin(
    this.entry, {
    required this.target,
    this.excluded = false,
    this.onTap,
  });

  final DemoPlanDevice entry;
  final bool target;
  final bool excluded;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final type = entry.device.type;
    final label = demoDeviceName(entry);
    final art = target && (type == 'light' || type == 'display')
        ? '$type-lit'
        : type;
    final pin = Container(
      key: ValueKey(('plan-device', entry.device.id, target)),
      decoration: BoxDecoration(
        color: target ? F2Tokens.raised : null,
        borderRadius: f2Tile,
        border: target ? Border.all(color: F2Tokens.now, width: 1.5) : null,
      ),
      padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 3),
      child: Opacity(
        opacity: excluded ? .38 : 1,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          spacing: 2,
          children: [
            CustomPaint(
              key: excluded
                  ? ValueKey(('plan-device-excluded', entry.device.id))
                  : null,
              foregroundPainter: excluded ? const _ExcludedMark() : null,
              child: PlanArt('device-$art', width: 20, height: 20),
            ),
            KoreanText(
              label,
              semanticsLabel: target ? '$label, 준비 대상 기기' : null,
              textAlign: TextAlign.center,
              style: f2Text(
                F2Tokens.typeAside,
                color: target ? F2Tokens.nowInk : F2Tokens.inkSoft,
                weight: target ? FontWeight.w800 : FontWeight.w600,
                height: 1.15,
              ),
            ),
          ],
        ),
      ),
    );
    if (onTap == null) return pin;
    return Semantics(
      button: true,
      toggled: !excluded,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(
            minWidth: f2TapSize,
            minHeight: f2TapSize,
          ),
          child: Center(widthFactor: 1, heightFactor: 1, child: pin),
        ),
      ),
    );
  }
}

/// A diagonal stroke over a device left out of SPIRA.
class _ExcludedMark extends CustomPainter {
  const _ExcludedMark();

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = F2Tokens.ink
      ..strokeWidth = 2
      ..strokeCap = StrokeCap.round;
    canvas.drawLine(
      Offset(size.width * .08, size.height * .08),
      Offset(size.width * .92, size.height * .92),
      paint,
    );
  }

  @override
  bool shouldRepaint(_ExcludedMark oldDelegate) => false;
}

class PlanArt extends StatelessWidget {
  const PlanArt(
    this.name, {
    super.key,
    required this.width,
    required this.height,
  });

  final String name;
  final double width;
  final double height;

  @override
  Widget build(BuildContext context) => Image.asset(
    'assets/f2/$name.png',
    width: width,
    height: height,
    fit: BoxFit.contain,
    excludeFromSemantics: true,
    errorBuilder: (_, _, _) => SizedBox(width: width, height: height),
  );
}
