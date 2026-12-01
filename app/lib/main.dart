import 'dart:async';

import 'package:flutter/foundation.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';

import 'api/app_api.dart';
import 'app_controller.dart';
import 'f2_tokens.g.dart';
import 'features/brand.dart';
import 'features/calendar.dart';
import 'features/f2_style.dart';
import 'features/labels.dart';
import 'features/our_home.dart';
import 'features/preparations.dart';
import 'features/setup.dart';
import 'korean_text.dart';
import 'platform/android_bridge.dart';
import 'platform/google_calendar.dart';
import 'platform/gallery.dart';
import 'theme.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  const rawUrl = String.fromEnvironment('SPIRA_BASE_URL');
  final baseUrl = Uri.tryParse(rawUrl);
  if (baseUrl == null ||
      baseUrl.host.isEmpty ||
      (!baseUrl.isScheme('http') && !baseUrl.isScheme('https')) ||
      baseUrl.userInfo.isNotEmpty ||
      baseUrl.hasQuery ||
      baseUrl.hasFragment) {
    runApp(
      const MaterialApp(
        debugShowCheckedModeBanner: false,
        home: ConfigurationNotice(),
      ),
    );
    return;
  }
  const calendarClientId = String.fromEnvironment('SPIRA_GOOGLE_CLIENT_ID');
  const household = String.fromEnvironment('SPIRA_HOUSEHOLD_ID');
  const peer = String.fromEnvironment('SPIRA_PEER', defaultValue: 'server');
  const previewProxy = String.fromEnvironment('SPIRA_PREVIEW_PROXY') == '1';
  const firstRun = String.fromEnvironment('SPIRA_FIRST_RUN') == '1';
  const devTools = String.fromEnvironment('SPIRA_DEV_TOOLS') == '1';
  const fixture = peer == 'fixture' || previewProxy;
  const buildToken = String.fromEnvironment('SPIRA_FIXTURE_APP_TOKEN');
  final api = AppApi(baseUrl);
  if (buildToken.isNotEmpty) api.token = buildToken;
  final android = !kIsWeb && defaultTargetPlatform == TargetPlatform.android;
  final reader = !android || calendarClientId.isEmpty
      ? null
      : GoogleCalendarReader(calendarClientId);
  final gallery = OrderGallery();
  runApp(
    SpiraApp(
      devTools: devTools,
      app: AppController(
        api: api,
        platform: android ? AndroidBridge() : null,
        store: PreferencesAppStore(),
        browserPreview: kIsWeb && fixture,
        fixture: fixture,
        firstRun: firstRun,
        configuredHousehold: household.isEmpty ? null : household,
        readCalendar: reader?.call,
        disconnectCalendar: reader?.disconnect,
        pickImages: android || kIsWeb ? gallery.pick : null,
        recoverImages: android ? gallery.recover : null,
      ),
    ),
  );
}

class ConfigurationNotice extends StatelessWidget {
  const ConfigurationNotice({super.key});

  @override
  Widget build(BuildContext context) => const Scaffold(
    backgroundColor: F2Tokens.paper,
    body: SafeArea(child: _LaunchMessage('서버 주소를 설정해 주세요.')),
  );
}

class _LaunchMessage extends StatelessWidget {
  const _LaunchMessage(this.message);

  final String message;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, constraints) => SingleChildScrollView(
      padding: EdgeInsets.fromLTRB(32, constraints.maxWidth * .42 + 10, 32, 20),
      child: Semantics(
        liveRegion: true,
        child: KoreanText(
          message,
          textAlign: TextAlign.center,
          style: f2Text(F2Tokens.typeTitle, weight: FontWeight.w800),
        ),
      ),
    ),
  );
}

class SpiraApp extends StatelessWidget {
  const SpiraApp({required this.app, this.devTools = false, super.key});

  final AppController app;
  final bool devTools;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'SPIRA',
      debugShowCheckedModeBanner: false,
      theme: buildAppTheme(
        reduceMotion: MediaQuery.disableAnimationsOf(context),
      ),
      locale: const Locale('ko'),
      supportedLocales: const [Locale('ko')],
      // ignore: deprecated_member_use
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      home: _Home(app, devTools: devTools),
    );
  }
}

class _Home extends StatefulWidget {
  const _Home(this.app, {required this.devTools});

  final AppController app;
  final bool devTools;

  @override
  State<_Home> createState() => _HomeState();
}

class _HomeState extends State<_Home> with WidgetsBindingObserver {
  AppController get app => widget.app;
  _HomeTab _tab = _HomeTab.main;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    unawaited(app.start());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // On web, a visible window becomes inactive when another window has focus.
    app.setForeground(
      state == AppLifecycleState.resumed || state == AppLifecycleState.inactive,
    );
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    app.dispose();
    super.dispose();
  }

  bool _tokenSaveError = false;

  Future<void> _token() async {
    final token = await showDialog<String>(
      context: context,
      animationStyle: MediaQuery.disableAnimationsOf(context)
          ? AnimationStyle.noAnimation
          : null,
      barrierColor: F2Tokens.paper,
      builder: (_) => const Stack(
        children: [
          Positioned(
            top: 0,
            left: 0,
            right: 0,
            height: kToolbarHeight,
            child: ExcludeSemantics(
              child: IgnorePointer(child: SpiraTopBar(f2: true)),
            ),
          ),
          _TokenDialog(title: '서버 접속 토큰', label: '접속 토큰'),
        ],
      ),
    );
    if (token == null || !mounted) return;
    try {
      await app.useToken(token);
      if (mounted && _tokenSaveError) setState(() => _tokenSaveError = false);
    } catch (_) {
      if (mounted) setState(() => _tokenSaveError = true);
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: app,
    builder: (context, _) {
      final ready = !app.starting && app.step == SetupStep.ready;
      final welcome = app.step == SetupStep.welcome;
      final lastCheck = app.lastServerCheck;
      final tokenPrompt =
          _tokenSaveError || (!widget.devTools && app.needsToken);
      final background = !ready
          ? null
          : switch (_tab) {
              _HomeTab.main => preparationBackground(app),
              _HomeTab.ourHome => const LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [Color(0xFFF3EADE), Color(0xFFF6EEE3), F2Tokens.paper],
                stops: [0, .12, .53],
              ),
              _HomeTab.calendar => const LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [
                  Color(0xFFF5EFE9),
                  Color(0xFFF8F3ED),
                  Color(0xFFFBF8F3),
                ],
                stops: [0, .14, .42],
              ),
            };
      return DecoratedBox(
        decoration: BoxDecoration(gradient: background, color: F2Tokens.paper),
        child: Scaffold(
          backgroundColor: Colors.transparent,
          appBar: welcome || app.starting
              ? null
              : SpiraTopBar(
                  f2: true,
                  background: ready ? Colors.transparent : F2Tokens.paper,
                  showFixtureLabel:
                      widget.devTools &&
                      app.fixture &&
                      (!ready || !app.demoPreview || _tab != _HomeTab.main),
                  onEnterToken:
                      widget.devTools &&
                          (app.needsToken ||
                              (ready && _tab == _HomeTab.ourHome))
                      ? _token
                      : null,
                ),
          body: SafeArea(
            bottom: !ready,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (tokenPrompt)
                  _ConnectionNotice(
                    app,
                    _tokenSaveError ? '접속 정보를 저장하지 못했어요.' : null,
                    action: TextButton(
                      style: f2ActionStyle(),
                      onPressed: _token,
                      child: const KoreanText('서버 연결에 필요한 접속 토큰 입력'),
                    ),
                  ),
                if (app.restoreError case final error?)
                  _ConnectionNotice(app, error),
                if (ready && app.serverUnavailable)
                  _ConnectionNotice(
                    app,
                    '서버에 연결할 수 없어요.',
                    detail: lastCheck == null
                        ? null
                        : '마지막 확인 ${seoulClock(lastCheck)}',
                  ),
                Expanded(
                  child: app.starting
                      ? const _LaunchMessage('저장된 정보를 불러오는 중이에요')
                      : ready
                      ? switch (_tab) {
                          _HomeTab.main => Preparations(
                            app,
                            devTools: widget.devTools,
                          ),
                          _HomeTab.calendar => PreparationCalendar(app),
                          _HomeTab.ourHome => OurHome(app),
                        }
                      : SetupScreen(app),
                ),
              ],
            ),
          ),
          bottomNavigationBar: ready
              ? _TabBar(
                  key: const ValueKey('home-tabs'),
                  selected: _tab,
                  f2: true,
                  onSelect: (tab) => setState(() => _tab = tab),
                )
              : null,
        ),
      );
    },
  );
}

class _ConnectionNotice extends StatelessWidget {
  const _ConnectionNotice(this.app, this.message, {this.action, this.detail});

  final AppController app;
  final String? message;
  final Widget? action;
  final String? detail;

  @override
  Widget build(BuildContext context) {
    final welcome = app.step == SetupStep.welcome;
    return Padding(
      padding: EdgeInsets.fromLTRB(20, welcome ? 10 : 0, 20, 4),
      child: F2Notice(
        message,
        weight: F2NoticeWeight.lead,
        error: message != null,
        action: action,
        detail: detail,
      ),
    );
  }
}

enum _HomeTab {
  main('준비', Icons.checklist_rounded),
  ourHome('우리 집', Icons.home_outlined),
  calendar('캘린더', Icons.calendar_month_outlined);

  const _HomeTab(this.label, this.icon);

  final String label;
  final IconData icon;
}

class _TabBar extends StatelessWidget {
  const _TabBar({
    super.key,
    required this.selected,
    required this.onSelect,
    required this.f2,
  });

  final _HomeTab selected;
  final ValueChanged<_HomeTab> onSelect;
  final bool f2;

  @override
  Widget build(BuildContext context) {
    if (f2) return _buildF2();
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    return SafeArea(
      minimum: const EdgeInsets.fromLTRB(20, 4, 20, 12),
      child: Align(
        alignment: Alignment.bottomCenter,
        heightFactor: 1,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 380),
          child: Material(
            color: appPaper,
            elevation: 4,
            shadowColor: colors.primary.withValues(alpha: .22),
            shape: StadiumBorder(
              side: BorderSide(color: colors.outlineVariant),
            ),
            child: Padding(
              padding: const EdgeInsets.all(5),
              child: Row(
                children: [
                  for (final tab in _HomeTab.values)
                    Expanded(
                      child: Semantics(
                        selected: tab == selected,
                        child: TextButton(
                          onPressed: () => onSelect(tab),
                          style: TextButton.styleFrom(
                            minimumSize: const Size(0, 48),
                            padding: const EdgeInsets.symmetric(
                              horizontal: 4,
                              vertical: 4,
                            ),
                            backgroundColor: tab == selected
                                ? colors.primaryContainer
                                : null,
                            foregroundColor: tab == selected
                                ? colors.primary
                                : colors.onSurfaceVariant,
                            textStyle: theme.textTheme.bodySmall?.copyWith(
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(tab.icon, size: 20),
                              KoreanText(
                                tab.label,
                                textAlign: TextAlign.center,
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildF2() => Material(
    color: F2Tokens.paper,
    shape: const Border(top: BorderSide(color: F2Tokens.line)),
    child: SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 14),
        child: Row(
          spacing: F2Tokens.space4,
          children: [
            for (final tab in _HomeTab.values)
              Expanded(
                child: Semantics(
                  selected: tab == selected,
                  button: true,
                  child: InkWell(
                    onTap: () => onSelect(tab),
                    focusColor: F2Tokens.nowHalo,
                    borderRadius: f2Tile,
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(minHeight: f2TapSize),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 4,
                          vertical: 5,
                        ),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          mainAxisAlignment: MainAxisAlignment.center,
                          spacing: F2Tokens.space4,
                          children: [
                            AnimatedContainer(
                              key: tab == selected
                                  ? const ValueKey('tab-selected')
                                  : null,
                              duration: const Duration(milliseconds: 160),
                              width: 56,
                              height: 28,
                              decoration: BoxDecoration(
                                color: tab == selected
                                    ? F2Tokens.nowSoft
                                    : Colors.transparent,
                                borderRadius: f2Round,
                              ),
                              alignment: Alignment.center,
                              child: CustomPaint(
                                size: const Size.square(20),
                                painter: _F2TabIcon(tab, tab == selected),
                              ),
                            ),
                            KoreanText(
                              tab.label,
                              textAlign: TextAlign.center,
                              style: f2Text(
                                F2Tokens.typeAside,
                                color: tab == selected
                                    ? F2Tokens.nowInk
                                    : F2Tokens.muted,
                                weight: tab == selected
                                    ? FontWeight.w800
                                    : FontWeight.w600,
                                tracking: -.01,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    ),
  );
}

class _F2TabIcon extends CustomPainter {
  const _F2TabIcon(this.tab, this.selected);

  final _HomeTab tab;
  final bool selected;

  @override
  void paint(Canvas canvas, Size size) {
    final ink = Paint()..color = F2Tokens.nowInk;
    final stroke = Paint()
      ..color = selected ? F2Tokens.nowInk : F2Tokens.muted
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.7
      ..strokeJoin = StrokeJoin.round
      ..strokeCap = StrokeCap.round;
    switch (tab) {
      case _HomeTab.main:
        // A preparation card: a sheet with a check and a line.
        final sheet = RRect.fromRectAndRadius(
          const Rect.fromLTWH(3.6, 2.8, 12.8, 14.6),
          const Radius.circular(2.6),
        );
        canvas.drawRRect(sheet, selected ? ink : stroke);
        final mark = Paint()
          ..color = selected ? F2Tokens.paper : F2Tokens.muted
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1.6
          ..strokeCap = StrokeCap.round
          ..strokeJoin = StrokeJoin.round;
        canvas.drawPath(
          Path()
            ..moveTo(6.6, 8.2)
            ..lineTo(8.6, 10.2)
            ..lineTo(12.8, 6),
          mark,
        );
        canvas.drawLine(
          const Offset(6.6, 13.6),
          const Offset(13.4, 13.6),
          mark,
        );
      case _HomeTab.ourHome:
        final home = Path()
          ..moveTo(3, 9.4)
          ..lineTo(10, 3.4)
          ..lineTo(17, 9.4)
          ..lineTo(17, 16)
          ..quadraticBezierTo(17, 17.4, 15.5, 17.4)
          ..lineTo(4.5, 17.4)
          ..quadraticBezierTo(3, 17.4, 3, 16)
          ..close();
        canvas.drawPath(home, selected ? ink : stroke);
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(8.2, 11.6, 3.6, 5.8),
            const Radius.circular(1),
          ),
          selected ? (Paint()..color = F2Tokens.paper) : stroke,
        );
      case _HomeTab.calendar:
        final body = RRect.fromRectAndRadius(
          const Rect.fromLTWH(3.2, 4.6, 13.6, 12.2),
          const Radius.circular(2.6),
        );
        canvas.drawRRect(body, stroke);
        if (selected) {
          canvas.save();
          canvas.clipRRect(body);
          canvas.drawRect(const Rect.fromLTWH(3.2, 4.6, 13.6, 4), ink);
          canvas.restore();
        } else {
          canvas.drawLine(
            const Offset(3.2, 8.6),
            const Offset(16.8, 8.6),
            stroke,
          );
        }
        for (final x in [7.0, 13.0]) {
          canvas.drawLine(Offset(x, 2.8), Offset(x, 5.6), stroke);
        }
    }
  }

  @override
  bool shouldRepaint(_F2TabIcon oldDelegate) =>
      tab != oldDelegate.tab || selected != oldDelegate.selected;
}

class _TokenDialog extends StatefulWidget {
  const _TokenDialog({required this.title, required this.label});

  final String title;
  final String label;

  @override
  State<_TokenDialog> createState() => _TokenDialogState();
}

class _TokenDialogState extends State<_TokenDialog> {
  final _text = TextEditingController();

  void _submit(String value) {
    final token = value.trim();
    if (token.isNotEmpty) Navigator.pop(context, token);
  }

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    const border = OutlineInputBorder(
      borderRadius: f2Tile,
      borderSide: BorderSide(color: F2Tokens.lineStrong, width: 1.5),
    );
    return Dialog(
      alignment: Alignment.topCenter,
      insetPadding: const EdgeInsets.fromLTRB(20, kToolbarHeight + 10, 20, 20),
      constraints: const BoxConstraints(maxWidth: 560),
      backgroundColor: F2Tokens.raised,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      child: DecoratedBox(
        decoration: BoxDecoration(
          color: F2Tokens.raised,
          borderRadius: f2Panel,
          border: Border.all(color: F2Tokens.line),
          boxShadow: const [f2RaisedShadow],
        ),
        child: SingleChildScrollView(
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 22),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 14,
            children: [
              KoreanText(
                widget.title,
                style: f2Text(
                  F2Tokens.typeTitle,
                  weight: FontWeight.w800,
                  height: 1.22,
                  tracking: -.035,
                ),
              ),
              TextField(
                controller: _text,
                obscureText: true,
                autocorrect: false,
                enableSuggestions: false,
                textInputAction: TextInputAction.done,
                onSubmitted: _submit,
                style: f2Text(F2Tokens.typeBody, weight: FontWeight.w600),
                decoration: InputDecoration(
                  hintText: widget.label,
                  hintStyle: f2Text(
                    F2Tokens.typeBody,
                    color: F2Tokens.muted,
                    weight: FontWeight.w600,
                  ),
                  filled: true,
                  fillColor: F2Tokens.paper,
                  constraints: const BoxConstraints(minHeight: f2TapSize),
                  contentPadding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 11,
                  ),
                  border: border,
                  enabledBorder: border,
                  focusedBorder: border.copyWith(
                    borderSide: const BorderSide(
                      color: F2Tokens.nowInk,
                      width: 2,
                    ),
                  ),
                ),
              ),
              Row(
                spacing: 8,
                children: [
                  Expanded(
                    child: TextButton(
                      style: f2ActionStyle(primary: false),
                      onPressed: () => Navigator.pop(context),
                      child: const KoreanText('취소'),
                    ),
                  ),
                  Expanded(
                    child: FilledButton(
                      style: f2ActionStyle(),
                      onPressed: () => _submit(_text.text),
                      child: const KoreanText('연결'),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
