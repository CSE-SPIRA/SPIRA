// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../app_controller.dart';
import '../contracts.dart' as wire;
import '../f2_tokens.g.dart';
import '../korean_text.dart';
import 'f2_style.dart';
import 'house_plan.dart';
import 'preparation_line.dart';
import 'setup.dart';
import 'status_badge.dart';

class OurHome extends StatefulWidget {
  const OurHome(this.app, {super.key});

  final AppController app;

  @override
  State<OurHome> createState() => _OurHomeState();
}

class _OurHomeState extends State<OurHome> {
  late final _inventory = readDemoHomePlan(DefaultAssetBundle.of(context));

  @override
  Widget build(BuildContext context) {
    final app = widget.app;
    final heading = f2Text(
      F2Tokens.typeTitle,
      weight: FontWeight.w800,
      tracking: -.025,
    );
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(20, 10, 20, 20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          FutureBuilder(
            future: _inventory,
            builder: (context, snapshot) {
              if (snapshot.hasError || snapshot.data?.isEmpty == true) {
                return Semantics(
                  liveRegion: true,
                  child: ColoredBox(
                    color: F2Tokens.errorSoft,
                    child: Align(
                      alignment: Alignment.centerLeft,
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(
                          maxWidth: f2LeadWidth,
                        ),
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
                );
              }
              if (snapshot.data case final inventory?) {
                return _HomeInventory(app, inventory);
              }
              return const SizedBox.shrink();
            },
          ),
          for (final error in app.controlErrors.values.toSet())
            StatusMessage(error),
          const SizedBox(height: 14),
          const Divider(height: 1, color: F2Tokens.line),
          const SizedBox(height: 16),
          HouseholdTypesForm(
            app,
            title: '가구 유형',
            button: '가구 유형 저장',
            onSave: app.updateHousehold,
            f2: true,
          ),
          const SizedBox(height: 14),
          const Divider(height: 1, color: F2Tokens.line),
          const SizedBox(height: 16),
          KoreanText('Google 캘린더', style: heading),
          const SizedBox(height: 10),
          KoreanText(
            app.calendarConnected ? '연결됨' : '연결 안 됨',
            style: f2Text(F2Tokens.typeSupport, color: F2Tokens.muted),
          ),
          if (app.readCalendar != null) ...[
            const SizedBox(height: 8),
            TextButton(
              style: f2ButtonStyle(
                shape: const RoundedRectangleBorder(borderRadius: f2Tile),
                background: F2Tokens.ink,
                foreground: F2Tokens.paper,
                fontSize: F2Tokens.typeBody,
                padding: const EdgeInsets.symmetric(
                  horizontal: 18,
                  vertical: 13,
                ),
              ),
              onPressed: app.busy
                  ? null
                  : app.calendarConnected
                  ? app.disconnectGoogle
                  : app.connectGoogle,
              child: KoreanText(
                app.calendarConnected ? 'Google 연결 해제' : 'Google 연결',
              ),
            ),
          ],
          if (app.calendarError case final error?) StatusMessage(error),
        ],
      ),
    );
  }
}

class _HomeInventory extends StatelessWidget {
  const _HomeInventory(this.app, this.inventory);

  final AppController app;
  final Map<String?, List<DemoPlanDevice>> inventory;

  @override
  Widget build(BuildContext context) {
    final devices = {
      for (final room in inventory.values)
        for (final entry in room) entry.device.id: entry,
    };
    final active = <Widget>[];
    for (final card in app.activeCards) {
      if (card.stopped || app.isMemory(card)) continue;
      final tasks = {
        for (final task
            in app.rationaleFor(card.episodeId)?.tasks ?? const <wire.Task>[])
          if (task.cardId == card.cardId) task.taskId: task,
      };
      for (final line in card.lines) {
        final targetNames = {
          for (final target
              in tasks[line.taskId]?.devices ?? const <wire.Device>[])
            if (devices[target.id] case final entry?
                when target.type == entry.device.type &&
                    (target.room == null || target.room == entry.device.room))
              demoDeviceName(entry),
        };
        if (targetNames.isNotEmpty) {
          active.add(_HomeLine(app, card, line, targetNames.join('·')));
        }
      }
    }
    return Column(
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
        HousePlan(targets: const {}, outlined: false, inventory: inventory),
        for (final MapEntry(:key, :value) in inventory.entries)
          _HomeRoom(key ?? '방 미지정', value),
        if (active.isNotEmpty) ...[
          const SizedBox(height: 14),
          const Divider(height: 1, color: F2Tokens.line),
          const SizedBox(height: 10),
          Column(spacing: 4, children: active),
        ],
      ],
    );
  }
}

class _HomeRoom extends StatelessWidget {
  const _HomeRoom(this.room, this.devices);

  final String room;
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
            _HomeDevice(
              key: ValueKey('sample-device-${entry.device.id}'),
              entry: entry,
            ),
        ],
      ),
    );
  }
}

class _HomeDevice extends StatelessWidget {
  const _HomeDevice({super.key, required this.entry});

  final DemoPlanDevice entry;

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

class _HomeLine extends StatelessWidget {
  const _HomeLine(this.app, this.card, this.line, this.targets);

  final AppController app;
  final wire.Card card;
  final wire.LineElement line;
  final String targets;

  @override
  Widget build(BuildContext context) {
    final pending = app.linePending(card, line);
    final canTurnOff =
        line.state != wire.LineState.OFF && app.canSwitch(card, line);
    return PreparationLine(
      key: ValueKey(('home-line', card.cardId, line.taskId)),
      card: card,
      line: line,
      tiled: false,
      echoed: false,
      pending: pending,
      canSwitch: false,
      targetDevices: targets,
      action: TextButton(
        style: f2ButtonStyle(
          background: F2Tokens.paper,
          disabledBackground: F2Tokens.paper,
          side: BorderSide(
            color: pending || !canTurnOff ? F2Tokens.line : F2Tokens.lineStrong,
          ),
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        ),
        onPressed: pending || !canTurnOff
            ? null
            : () => app.switchLine(card, line),
        child: Semantics(
          liveRegion: pending,
          child: KoreanText(pending ? '요청함' : '이 준비 끄기'),
        ),
      ),
    );
  }
}
