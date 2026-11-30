// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../app_controller.dart';
import '../contracts.dart' as wire;
import '../f2_tokens.g.dart';
import '../korean_text.dart';
import 'f2_style.dart';
import 'house_plan.dart';
import 'setup.dart';

class OurHome extends StatefulWidget {
  const OurHome(this.app, {super.key});

  final AppController app;

  @override
  State<OurHome> createState() => _OurHomeState();
}

class _OurHomeState extends State<OurHome> {
  late final _demoPlan = readDemoHomePlan(DefaultAssetBundle.of(context));

  // Display only: nothing is sent until the Server offers a delegation route.
  final _excluded = <String>{};

  void _toggle(String deviceId) => setState(() {
    if (!_excluded.remove(deviceId)) _excluded.add(deviceId);
  });

  @override
  Widget build(BuildContext context) => FutureBuilder(
    future: _demoPlan,
    builder: (context, snapshot) => _buildHome(snapshot),
  );

  Widget _buildHome(AsyncSnapshot<DemoHomePlan> snapshot) {
    final app = widget.app;
    final plan = snapshot.data;
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(20, 10, 20, 20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (snapshot.hasError || plan?.rooms.isEmpty == true)
            Semantics(
              liveRegion: true,
              child: ColoredBox(
                color: F2Tokens.errorSoft,
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: f2LeadWidth),
                    child: KoreanText(
                      '집 기기를 불러오지 못했어요.',
                      style: f2Text(
                        F2Tokens.typeHero,
                        color: F2Tokens.error,
                        weight: FontWeight.w800,
                        tracking: -.04,
                      ),
                    ),
                  ),
                ),
              ),
            )
          else if (plan != null)
            _HomeInventory(
              app,
              plan.rooms,
              excluded: _excluded,
              onDeviceTap: _toggle,
            )
          else
            const SizedBox.shrink(),
          const SizedBox(height: 14),
          const Divider(height: 1, color: F2Tokens.line),
          const SizedBox(height: 16),
          _HouseholdTypes(app, defaultTypes: plan?.householdTypes ?? const {}),
        ],
      ),
    );
  }
}

class _HomeInventory extends StatelessWidget {
  const _HomeInventory(
    this.app,
    this.inventory, {
    required this.excluded,
    required this.onDeviceTap,
  });

  final AppController app;
  final Map<String?, List<DemoPlanDevice>> inventory;
  final Set<String> excluded;
  final ValueChanged<String> onDeviceTap;

  /// Devices targeted by running lines of open cards, matched through the
  /// rationale as on the Main card.
  Set<String> _runningTargets() {
    final known = {
      for (final room in inventory.values)
        for (final entry in room) entry.device.id: entry.device,
    };
    return {
      for (final card in app.activeCards)
        if (!card.stopped && !app.isMemory(card))
          for (final task
              in app.rationaleFor(card.episodeId)?.tasks ?? const <wire.Task>[])
            if (task.cardId == card.cardId &&
                card.lines.any(
                  (line) =>
                      line.taskId == task.taskId &&
                      line.state == wire.LineState.RUNNING,
                ))
              for (final target in task.devices)
                if (known[target.id] case final device?
                    when target.type == device.type &&
                        (target.room == null || target.room == device.room))
                  target.id,
    };
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      KoreanText(
        '기기',
        style: f2Text(
          F2Tokens.typeHero,
          weight: FontWeight.w800,
          tracking: -.04,
        ),
      ),
      Padding(
        padding: const EdgeInsets.only(top: 4, bottom: 8),
        child: KoreanText(
          '예시 집',
          style: f2Text(F2Tokens.typeSupport, color: F2Tokens.muted),
        ),
      ),
      HousePlan(
        targets: _runningTargets(),
        outlined: false,
        inventory: inventory,
        excluded: excluded,
        onDeviceTap: onDeviceTap,
      ),
    ],
  );
}

/// The chosen household types, read-only until `수정` opens the full form.
class _HouseholdTypes extends StatefulWidget {
  const _HouseholdTypes(this.app, {required this.defaultTypes});

  final AppController app;
  final Set<String> defaultTypes;

  @override
  State<_HouseholdTypes> createState() => _HouseholdTypesState();
}

class _HouseholdTypesState extends State<_HouseholdTypes> {
  bool _editing = false;

  Future<void> _save(Set<String> types) async {
    final app = widget.app;
    await app.updateHousehold(types);
    if (mounted && app.setupError == null) setState(() => _editing = false);
  }

  @override
  Widget build(BuildContext context) {
    final app = widget.app;
    final heading = f2Text(
      F2Tokens.typeTitle,
      weight: FontWeight.w800,
      tracking: -.025,
    );
    if (_editing) {
      return HouseholdTypesForm(
        app,
        key: const ValueKey('household-types-edit'),
        title: '가구 유형',
        button: '저장',
        onSave: _save,
        onCancel: () => setState(() => _editing = false),
        defaultTypes: widget.defaultTypes,
      );
    }
    final types = app.householdTypes.isEmpty
        ? widget.defaultTypes
        : app.householdTypes;
    return Column(
      key: const ValueKey('household-types-summary'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Expanded(child: KoreanText('가구 유형', style: heading)),
            TextButton(
              style: f2ButtonStyle(
                side: const BorderSide(color: F2Tokens.lineStrong),
              ),
              onPressed: app.busy
                  ? null
                  : () => setState(() => _editing = true),
              child: const KoreanText('수정'),
            ),
          ],
        ),
        const SizedBox(height: 10),
        Wrap(
          spacing: 7,
          runSpacing: 7,
          children: [
            for (final type in types)
              DecoratedBox(
                decoration: const ShapeDecoration(
                  color: F2Tokens.ink,
                  shape: StadiumBorder(),
                ),
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 13,
                    vertical: 7,
                  ),
                  child: KoreanText(
                    type,
                    style: f2Text(
                      F2Tokens.typeSupport,
                      color: F2Tokens.paper,
                      weight: FontWeight.w700,
                      height: 1.3,
                    ),
                  ),
                ),
              ),
          ],
        ),
      ],
    );
  }
}
