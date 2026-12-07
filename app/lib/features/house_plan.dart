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
    return Semantics(
      container: true,
      label: '방별 기기',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 8,
        children: [
          for (final room in rooms)
            _Room(
              room: room,
              devices: inventory[room]!,
              targets: widget.targets,
              outlined: widget.outlined,
              showOtherDevicesAsDots: widget.showOtherDevicesAsDots,
              excluded: widget.excluded,
              onDeviceTap: widget.onDeviceTap,
            ),
        ],
      ),
    );
  }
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
    final art = switch (room) {
      '현관' => 'entrance',
      '거실' => lit ? 'living_room-lit' : 'living_room',
      '주방' => 'kitchen',
      '다용도실' => 'utility',
      _ => null,
    };
    final heading = Row(
      mainAxisSize: MainAxisSize.min,
      spacing: 5,
      children: [
        if (art != null)
          ExcludeSemantics(child: PlanArt('room-$art', width: 24, height: 14)),
        Flexible(
          child: KoreanText(
            room ?? '방 미지정',
            style: f2Text(14, weight: FontWeight.w800),
          ),
        ),
      ],
    );
    Widget pin(DemoPlanDevice entry, {bool horizontal = false}) => _DevicePin(
      entry,
      target: targets.contains(entry.device.id),
      excluded: excluded.contains(entry.device.id),
      horizontal: horizontal,
      onTap: onDeviceTap == null ? null : () => onDeviceTap!(entry.device.id),
    );
    final largeText = MediaQuery.textScalerOf(context).scale(12) > 16;
    return Container(
      key: ValueKey(('plan-room', room, lit)),
      decoration: BoxDecoration(
        color: outlined ? Colors.transparent : reviewPaper,
        borderRadius: f2Tile,
        border: Border.all(color: reviewLine),
      ),
      padding: const EdgeInsets.all(8),
      child: LayoutBuilder(
        builder: (context, constraints) {
          if (pins.length == 1 &&
              otherDeviceCount == 0 &&
              constraints.maxWidth >= 280 &&
              !largeText) {
            return Row(
              spacing: 8,
              children: [
                SizedBox(width: 100, child: heading),
                Expanded(child: pin(pins.single, horizontal: true)),
              ],
            );
          }
          final columns = constraints.maxWidth >= 288 && !largeText ? 3 : 2;
          final tileWidth =
              (constraints.maxWidth - 6 * (columns - 1)) / columns;
          return Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 6,
            children: [
              heading,
              if (pins.isNotEmpty)
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    for (final entry in pins)
                      SizedBox(width: tileWidth, child: pin(entry)),
                  ],
                ),
              if (otherDeviceCount > 0)
                Semantics(
                  label: '다른 기기 $otherDeviceCount대',
                  child: Wrap(
                    spacing: 4,
                    children: List.filled(
                      otherDeviceCount,
                      const SizedBox.square(
                        dimension: 6,
                        child: DecoratedBox(
                          decoration: BoxDecoration(
                            color: F2Tokens.lineStrong,
                            shape: BoxShape.circle,
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
            ],
          );
        },
      ),
    );
  }
}

class _DevicePin extends StatelessWidget {
  const _DevicePin(
    this.entry, {
    required this.target,
    this.excluded = false,
    required this.horizontal,
    this.onTap,
  });

  final DemoPlanDevice entry;
  final bool target;
  final bool excluded;
  final bool horizontal;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final type = entry.device.type;
    final label = demoDeviceName(entry);
    final art = target && (type == 'light' || type == 'display')
        ? '$type-lit'
        : type;
    final icon = CustomPaint(
      key: excluded
          ? ValueKey(('plan-device-excluded', entry.device.id))
          : null,
      foregroundPainter: excluded ? const _ExcludedMark() : null,
      child: type == 'boiler'
          ? Icon(deviceIcons[type], size: 29, color: reviewInk)
          : PlanArt('device-$art', width: 29, height: 29),
    );
    final name = KoreanText(
      label,
      semanticsLabel: target ? '$label, 준비 대상 기기' : null,
      textAlign: horizontal ? TextAlign.left : TextAlign.center,
      style: f2Text(
        12,
        color: target ? reviewInk : F2Tokens.inkSoft,
        weight: FontWeight.w700,
        height: 1.18,
      ),
    );
    final pin = Container(
      key: ValueKey(('plan-device', entry.device.id, target)),
      constraints: BoxConstraints(minHeight: horizontal ? f2TapSize : 62),
      decoration: BoxDecoration(
        color: target ? const Color(0xFFFFF0E3) : const Color(0xFFF4EDE3),
        borderRadius: const BorderRadius.all(Radius.circular(9)),
        border: Border.all(
          color: target ? const Color(0xFFDE8E67) : reviewLine,
        ),
      ),
      child: Stack(
        alignment: Alignment.center,
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
            child: Opacity(
              opacity: excluded ? .38 : 1,
              child: horizontal
                  ? Row(
                      spacing: 6,
                      children: [
                        icon,
                        Expanded(child: name),
                      ],
                    )
                  : Column(
                      mainAxisSize: MainAxisSize.min,
                      spacing: 2,
                      children: [icon, name],
                    ),
            ),
          ),
          if (target)
            const Positioned(
              right: 5,
              top: 5,
              child: SizedBox.square(
                dimension: 6,
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    color: reviewOrange,
                    shape: BoxShape.circle,
                  ),
                ),
              ),
            ),
        ],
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
          child: pin,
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
