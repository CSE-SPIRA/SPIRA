import 'dart:convert';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../app_controller.dart';
import '../household_types.dart';
import '../korean_text.dart';
import '../f2_tokens.g.dart';
import 'f2_style.dart';
import 'brand.dart';
import 'sample_devices.dart';
import 'house_plan.dart';

class SetupScreen extends StatelessWidget {
  const SetupScreen(this.app, {super.key});

  final AppController app;

  @override
  Widget build(BuildContext context) {
    final step = app.step;
    if (step == SetupStep.devices) return _DeviceReview(app);
    return ListView(
      key: ValueKey(step),
      padding: const EdgeInsets.fromLTRB(20, 10, 20, 20),
      children: [
        if (step != SetupStep.welcome) _SetupProgress(step),
        if (app.setupError case final error?
            when step != SetupStep.household) ...[
          F2Notice(error, error: true),
          const SizedBox(height: 14),
        ],
        switch (step) {
          SetupStep.welcome => _welcome(),
          SetupStep.calendar => _calendar(),
          SetupStep.household => HouseholdTypesForm(
            app,
            title: '가구 유형',
            button: '우리 집 만들기',
            onSave: app.submitHousehold,
            validateCombinations: true,
          ),
          SetupStep.connection => _connection(context),
          _ => const SizedBox.shrink(),
        },
      ],
    );
  }

  Widget _welcome() => LayoutBuilder(
    builder: (context, constraints) => Padding(
      padding: EdgeInsets.fromLTRB(4, constraints.maxWidth * .28, 4, 0),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 14,
        children: [
          const SpiraMark(large: true, f2: true),
          KoreanText(
            '온라인 주문을 보고, 그날에 맞춰 집을 미리 준비해요.',
            style: f2Text(
              F2Tokens.typeHero,
              weight: FontWeight.w800,
              height: 1.28,
            ),
          ),
          FilledButton(
            style: f2ActionStyle(),
            onPressed: app.busy ? null : app.startSetup,
            child: const KoreanText('시작하기'),
          ),
        ],
      ),
    ),
  );

  Widget _calendar() {
    final canConnect = app.readCalendar != null;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 14,
      children: [
        _setupTitle(canConnect ? 'Google 계정으로 시작' : 'Google 캘린더'),
        KoreanText(
          canConnect ? '앞으로 14일의 일정을 참고해 준비할게요.' : 'Google 연결 없이 시작할 수 있어요.',
          style: f2Text(
            F2Tokens.typeBody,
            color: F2Tokens.inkSoft,
            height: 1.5,
          ),
        ),
        if (app.calendarError case final error?) F2Notice(error, error: true),
        Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 8,
          children: [
            if (canConnect)
              FilledButton(
                style: f2ActionStyle(),
                onPressed: app.busy
                    ? null
                    : () => app.finishCalendar(connect: true),
                child: const KoreanText('Google로 계속'),
              ),
            FilledButton(
              style: f2ActionStyle(primary: !canConnect),
              onPressed: app.busy
                  ? null
                  : () => app.finishCalendar(connect: false),
              child: const KoreanText('건너뛰기'),
            ),
          ],
        ),
      ],
    );
  }

  Widget _connection(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    spacing: 14,
    children: [
      _setupTitle('집 허브 연결 코드'),
      if (app.connectionCode case final code?) ...[
        KoreanText(
          '이 코드를 집 허브에 입력하세요',
          style: f2Text(F2Tokens.typeBody, color: F2Tokens.inkSoft),
        ),
        Container(
          padding: const EdgeInsets.all(16),
          constraints: const BoxConstraints(minHeight: 72),
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: F2Tokens.surface,
            borderRadius: f2Tile,
            border: Border.all(color: F2Tokens.lineStrong, width: 1.5),
          ),
          child: SelectableText(
            code,
            style: f2Text(
              F2Tokens.typeBody,
              weight: FontWeight.w700,
              numbers: true,
            ),
          ),
        ),
        TextButton(
          style: f2ActionStyle(primary: false),
          onPressed: () async {
            await Clipboard.setData(ClipboardData(text: code));
            if (!context.mounted) return;
            ScaffoldMessenger.of(context).showSnackBar(
              SnackBar(
                backgroundColor: F2Tokens.ink,
                content: KoreanText(
                  '연결 코드를 복사했어요',
                  style: f2Text(F2Tokens.typeSupport, color: F2Tokens.paper),
                ),
              ),
            );
          },
          child: const KoreanText('연결 코드 복사'),
        ),
      ],
      FilledButton(
        style: f2ActionStyle(),
        onPressed: app.busy ? null : app.completeConnection,
        child: const KoreanText('다음'),
      ),
    ],
  );
}

Widget _setupTitle(String text) => KoreanText(
  text,
  style: f2Text(
    F2Tokens.typeTitle,
    weight: FontWeight.w800,
    tracking: -.035,
    height: 1.22,
  ),
);

class _SetupProgress extends StatelessWidget {
  const _SetupProgress(this.step);

  final SetupStep step;

  @override
  Widget build(BuildContext context) {
    final current = step.index;
    final total = SetupStep.devices.index;
    return KoreanText(
      '$current / $total',
      semanticsLabel: '전체 $total단계 중 $current단계',
      style: f2Text(
        F2Tokens.typeSupport,
        weight: FontWeight.w800,
        numbers: true,
      ),
    );
  }
}

class _DeviceReview extends StatefulWidget {
  const _DeviceReview(this.app);

  final AppController app;

  @override
  State<_DeviceReview> createState() => _DeviceReviewState();
}

class _DeviceReviewState extends State<_DeviceReview> {
  late final _demoPlan = readDemoHomePlan(DefaultAssetBundle.of(context));

  @override
  Widget build(BuildContext context) => FutureBuilder(
    future: _demoPlan,
    builder: (context, snapshot) {
      final app = widget.app;
      final inventory = snapshot.data?.rooms;
      final ready = inventory?.isNotEmpty == true;
      final save = FilledButton(
        style: f2ActionStyle(),
        onPressed: app.busy || !ready ? null : app.finishDevices,
        child: const KoreanText('저장'),
      );
      final review = ListView(
        padding: const EdgeInsets.fromLTRB(20, 10, 20, 20),
        children: [
          const _SetupProgress(SetupStep.devices),
          _setupTitle('집 기기 확인'),
          const SizedBox(height: 14),
          if (ready) ...[
            KoreanText(
              '예시 집',
              style: f2Text(F2Tokens.typeSupport, color: F2Tokens.muted),
            ),
            if (app.hasDelegationRoute)
              KoreanText('맡기기', style: f2Text(F2Tokens.typeSupport))
            else
              KoreanText(
                '기기별로 맡길지는 집 허브가 연결되면 고를 수 있어요.',
                style: f2Text(F2Tokens.typeSupport, color: F2Tokens.muted),
              ),
            KoreanText(
              'SPIRA가 하지 않는 일',
              style: f2Text(F2Tokens.typeSupport, color: F2Tokens.muted),
            ),
            for (final MapEntry(:key, :value) in inventory!.entries)
              DemoDeviceRoom(
                key ?? '방 미지정',
                value,
                showDelegation: app.hasDelegationRoute,
              ),
          ] else if (snapshot.connectionState == ConnectionState.done)
            const F2Notice('집 기기를 불러오지 못했어요.', error: true)
          else
            const F2Notice('집 기기를 불러오는 중이에요'),
          if (!ready) ...[const SizedBox(height: 22), save],
        ],
      );
      if (!ready) return review;
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(child: review),
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 8, 20, 20),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              spacing: 8,
              children: [
                if (app.setupError case final error?)
                  F2Notice(error, error: true),
                save,
              ],
            ),
          ),
        ],
      );
    },
  );
}

class HouseholdTypesForm extends StatefulWidget {
  const HouseholdTypesForm(
    this.app, {
    super.key,
    required this.title,
    required this.button,
    required this.onSave,
    this.defaultTypes = const {},
    this.validateCombinations = false,
    this.onCancel,
  });

  final AppController app;
  final String title;
  final String button;
  final Future<void> Function(Set<String>) onSave;
  final VoidCallback? onCancel;
  final Set<String> defaultTypes;
  final bool validateCombinations;

  @override
  State<HouseholdTypesForm> createState() => _HouseholdTypesFormState();
}

class _HouseholdTypesFormState extends State<HouseholdTypesForm> {
  static const _axisLabels = {
    'size': '인원',
    'composition': '구성',
    'life_stage': '생활 단계',
    'work_style': '근무 형태',
    'pets': '반려동물',
  };

  late final _catalog = _readCatalog(DefaultAssetBundle.of(context));
  Set<String>? _editedTypes;
  String? _error;

  Future<HouseholdTypeCatalog> _readCatalog(AssetBundle bundle) async =>
      HouseholdTypeCatalog.fromJson(
        jsonDecode(await bundle.loadString(HouseholdTypeCatalog.asset))
            as Map<String, dynamic>,
      );

  bool get _editingProfile => widget.onCancel != null;

  @override
  Widget build(BuildContext context) {
    final form = Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_editingProfile)
          KoreanText(
            widget.title,
            style: f2Text(
              23,
              weight: FontWeight.w800,
              tracking: -.03,
              height: 1.5,
            ),
          )
        else
          _setupTitle(widget.title),
        FutureBuilder(
          future: _catalog,
          builder: (context, snapshot) {
            if (snapshot.hasError) {
              return const F2Notice('가구 유형을 불러오지 못했어요.', error: true);
            }
            if (snapshot.data case final catalog?) return _form(catalog);
            return const F2Notice('가구 유형을 불러오는 중이에요');
          },
        ),
      ],
    );
    if (!_editingProfile) return form;
    return Container(
      decoration: BoxDecoration(
        color: reviewPaper,
        border: Border.all(color: reviewLine),
        borderRadius: f2Panel,
      ),
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 14),
      child: form,
    );
  }

  Widget _form(HouseholdTypeCatalog catalog) {
    final app = widget.app;
    final types =
        _editedTypes ??
        (app.householdTypes.isEmpty ? widget.defaultTypes : app.householdTypes);
    final blockedReason = widget.validateCombinations
        ? catalog.blockedReason(types)
        : null;
    const selectionFill = Color(0xFFFBE9DE);
    const selectionLine = Color(0xFFDB9E83);
    const controlShape = RoundedRectangleBorder(
      borderRadius: BorderRadius.all(Radius.circular(8)),
    );
    final selectedInk = _editingProfile ? reviewInk : F2Tokens.paper;
    final selectedBorder = _editingProfile ? selectionLine : F2Tokens.ink;
    final unselectedBorder = _editingProfile ? reviewLine : F2Tokens.lineStrong;
    final save = FilledButton(
      style: _editingProfile
          ? f2ButtonStyle(
              background: reviewInk,
              foreground: Colors.white,
              shape: controlShape,
              fontSize: F2Tokens.typeBody,
            )
          : f2ActionStyle(),
      onPressed: app.busy || types.isEmpty || blockedReason != null
          ? null
          : () async {
              await widget.onSave({...types});
              if (mounted) setState(() => _error = app.setupError);
            },
      child: KoreanText(widget.button),
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final axis in catalog.axes.entries) ...[
          if (!_editingProfile)
            const SizedBox(height: 14)
          else if (axis.key != catalog.axes.keys.first)
            const Divider(height: 16, color: reviewLine),
          KoreanText(
            _axisLabels[axis.key]!,
            style: f2Text(
              F2Tokens.typeSupport,
              color: F2Tokens.muted,
              weight: FontWeight.w800,
            ),
          ),
          SizedBox(height: _editingProfile ? 2 : 8),
          Wrap(
            spacing: _editingProfile ? 6 : 7,
            runSpacing: _editingProfile ? 0 : 4,
            children: [
              for (final type in axis.value.types)
                FilterChip(
                  label: _HouseholdChipLabel(
                    type,
                    selected: types.contains(type),
                    showIndicator: _editingProfile,
                  ),
                  selected: types.contains(type),
                  labelStyle: f2Text(
                    F2Tokens.typeSupport,
                    color: types.contains(type) ? selectedInk : F2Tokens.ink,
                    weight: types.contains(type)
                        ? FontWeight.w700
                        : FontWeight.w600,
                    height: 1.3,
                  ),
                  showCheckmark: false,
                  backgroundColor: _editingProfile
                      ? reviewPaper
                      : F2Tokens.paper,
                  selectedColor: _editingProfile ? selectionFill : F2Tokens.ink,
                  shape: _editingProfile ? controlShape : const StadiumBorder(),
                  padding: _editingProfile
                      ? const EdgeInsets.symmetric(horizontal: 4, vertical: 5)
                      : const EdgeInsets.symmetric(horizontal: 9, vertical: 7),
                  labelPadding: const EdgeInsets.symmetric(horizontal: 4),
                  materialTapTargetSize: MaterialTapTargetSize.padded,
                  visualDensity: _editingProfile
                      ? const VisualDensity(vertical: -1)
                      : VisualDensity.standard,
                  side: BorderSide(
                    color: types.contains(type)
                        ? selectedBorder
                        : unselectedBorder,
                  ),
                  onSelected: app.busy
                      ? null
                      : (selected) => setState(() {
                          _error = null;
                          final draft = _editedTypes ??= {...types};
                          if (selected) {
                            if (axis.value.pickOne) {
                              draft.removeAll(axis.value.types);
                            }
                            draft.add(type);
                          } else {
                            draft.remove(type);
                          }
                        }),
                ),
            ],
          ),
        ],
        if (_editingProfile)
          const Divider(height: 16, color: reviewLine)
        else
          const SizedBox(height: 10),
        if (blockedReason ?? _error case final error?) ...[
          F2Notice(error, error: true),
          const SizedBox(height: 8),
        ],
        if (widget.onCancel case final cancel?)
          Row(
            children: [
              Expanded(
                child: TextButton(
                  style: f2ButtonStyle(
                    background: reviewPaper,
                    shape: controlShape,
                    side: const BorderSide(color: reviewLine),
                    fontSize: F2Tokens.typeBody,
                  ),
                  onPressed: app.busy ? null : cancel,
                  child: const KoreanText('취소'),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(flex: 2, child: save),
            ],
          )
        else
          save,
      ],
    );
  }
}

class _HouseholdChipLabel extends StatelessWidget {
  const _HouseholdChipLabel(
    this.type, {
    required this.selected,
    required this.showIndicator,
  });

  final String type;
  final bool selected;
  final bool showIndicator;

  @override
  Widget build(BuildContext context) {
    final text = Stack(
      alignment: Alignment.center,
      children: [
        for (final weight in [FontWeight.w600, FontWeight.w700])
          // Reserve space for both weights so a tap never changes the wrapping.
          if (weight == (selected ? FontWeight.w700 : FontWeight.w600))
            KoreanText(type)
          else
            IgnorePointer(
              child: ExcludeSemantics(
                child: RichText(
                  textScaler: MediaQuery.textScalerOf(context),
                  text: TextSpan(
                    text: type,
                    style: f2Text(
                      F2Tokens.typeSupport,
                      color: Colors.transparent,
                      weight: weight,
                      height: 1.3,
                    ),
                  ),
                ),
              ),
            ),
      ],
    );
    if (!showIndicator) return text;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        SizedBox(
          width: 12,
          child: selected
              ? const Icon(Icons.check, size: 11, color: reviewInk)
              : null,
        ),
        Flexible(child: text),
      ],
    );
  }
}
