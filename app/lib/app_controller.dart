import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:ui' as ui;

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart' show rootBundle;
import 'package:google_sign_in/google_sign_in.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api/app_api.dart';
import 'contracts.dart' as wire;
import 'platform/android_bridge.dart';
import 'platform/google_calendar.dart';
import 'platform/gallery.dart';
import 'sample_calendar.dart';

abstract interface class AppStore {
  Future<String?> read(String key);
  Future<void> write(String key, String value);
}

class PreferencesAppStore implements AppStore {
  final _preferences = SharedPreferencesAsync();

  @override
  Future<String?> read(String key) => _preferences.getString(key);

  @override
  Future<void> write(String key, String value) =>
      _preferences.setString(key, value);
}

enum SetupStep { welcome, calendar, household, connection, devices, ready }

const _idlePollInterval = Duration(seconds: 30);
const _activePollInterval = Duration(seconds: 3);
const _calendarSyncError = '캘린더를 동기화하지 못했어요.';
// Google event IDs use base32hex, with "_" also used for recurring instances.
const _phoneEventPrefix = 'local:';

typedef MemoryDate = ({String episodeId, String cardId, String startsAt});
typedef _ObservedCardDate = ({MemoryDate date, String? sharedAt});
typedef _LineRequest = ({
  String taskId,
  String text,
  bool turningOn,
  Set<String> previousTasks,
});

class AppController extends ChangeNotifier {
  AppController({
    required this.api,
    required this.platform,
    required this.store,
    required this.fixture,
    this.browserPreview = false,
    this.firstRun = false,
    this.hasDelegationRoute = false,
    this.readCalendar,
    this.disconnectCalendar,
    this.pickImages,
    this.recoverImages,
    this.configuredHousehold,
    Future<String> Function()? readHomePlan,
  }) : _readHomePlan =
           readHomePlan ??
           (() => rootBundle.loadString('assets/demo-home-plan.json'));

  final AppApi api;
  final AppPlatform? platform;
  final Future<String> Function() _readHomePlan;
  final AppStore store;
  final bool fixture;
  final bool browserPreview;
  final bool firstRun;
  final bool hasDelegationRoute;
  final CalendarReader? readCalendar;
  final Future<void> Function()? disconnectCalendar;
  final GalleryPicker? pickImages;
  final GalleryPicker? recoverImages;
  final String? configuredHousehold;

  bool get demoPreview => browserPreview && fixture && platform == null;
  bool get canShareExample =>
      demoPreview && !sharingExample && (canControl || serverUnavailable);

  String get _environment => jsonEncode([
    fixture,
    api.baseUrl.toString(),
    configuredHousehold,
    if (firstRun) 'first-run',
  ]);
  String get _scope => jsonEncode([_environment, household]);
  String get _setupKey => 'spira.setup.v1.$_environment';
  String get _snapshotKey => 'spira.snapshot.v1.$_scope';
  String get _calendarKey => 'spira.calendar.v1.$_scope';
  String get _ownCalendarKey => 'spira.own-calendar.v1.$_scope';
  String get _googleEditsKey => 'spira.google-calendar-edits.v1.$_scope';
  String get _orderShotsKey => 'spira.order-shots.v1.$_scope';
  String get _serverTokenKey => 'spira.server-token.v1.$_environment';
  String get _connectionKey => 'spira.connection.v1.$_environment';

  String? household;
  SetupStep step = SetupStep.welcome;
  String? connectionCode;
  bool starting = true;
  bool busy = false;
  bool stale = true;
  bool needsToken = false;
  bool refreshed = false;
  bool sharingExample = false;
  String? restoreError;
  String? setupError;
  String? refreshError;
  String? uploadError;
  bool uploadDeferred = false;
  bool serverUnavailable = false;
  String? shareIssue;
  String? exampleShareError;
  int queuedShares = 0;
  ({String sourceId, String sharedAt})? _exampleShare;

  final householdTypes = <String>{};

  /// Devices left out of SPIRA, as the Server stores them (a demo reset clears them).
  final excludedDevices = <String>{};

  /// A device whose exclusion change is on its way to the Server.
  String? exclusionPending;
  String? exclusionError;
  final episodes = <String, wire.Episode>{};
  final cards = <String, wire.Card>{};
  final accepted = <String>{};
  final _episodeHistory = <String, wire.EpisodeListEpisode>{};
  final _cardStarts = <String, _ObservedCardDate>{};
  final _captures = <String, List<Uint8List>>{};

  // A small copy of each order's first screenshot, kept on this phone for its memory (the Server keeps none).
  final _orderShots = <String, Uint8List>{};
  static const _keptShots = 6;
  static const _shotWidth = 300;
  String? _lastIntake;
  // Orders with nothing to prepare that the user has looked at; Main goes back to the upload box.
  final _doneOrders = <String>{};
  String? _mainMemoryId;
  final _mainMemoryCards = <String, wire.Card>{};
  String? _closedRationaleId;
  ({String episodeId, String sharedAt})? _savedPreviewMemory;
  final _startedTasks = <String, Set<String>>{};
  final _pendingStops = <String, Set<String>>{};
  final _uncertainStops = <String>{};
  final _pendingLines = <(String, String), _LineRequest>{};
  final controlErrors = <String, String>{};
  final _notifications = <String, List<String>>{};
  final _rationaleReads = <String, Future<void>>{};
  final _rationales = <String, wire.Rationale>{};
  bool pickingImages = false;
  String? galleryError;
  ({String sourceId, String sharedAt, List<GalleryImage> images})? _gallery;
  bool get hasPendingSelection => _gallery != null;

  wire.Calendar? _googleCalendar;
  // A null entry hides an event by ID. Replacements keep the Google ID.
  Map<String, wire.CalendarEvent?> _googleEdits = {};
  // Against a Server the App owns its calendar (titles stay on the phone): the demo home's events at first,
  // then what the user adds, edits or deletes. Events within the next 14 days go to the Server.
  List<wire.CalendarEvent>? _ownEvents;
  DateTime? _serverNow;
  DateTime? get serverNow => _serverNow;
  DateTime? _calendarCheckedAt;
  DateTime? _profileReadAt;
  bool get _usesReplayCalendar => fixture || browserPreview;
  bool get showsSampleCalendar => !_calendarConnected && _usesReplayCalendar;
  bool get ownsCalendar => !_calendarConnected && !_usesReplayCalendar;
  bool get canEditCalendar => _calendarConnected || ownsCalendar;
  wire.Calendar get displayCalendar {
    if (_calendarConnected) {
      final events = <String, wire.CalendarEvent?>{
        for (final event
            in _googleCalendar?.events ?? const <wire.CalendarEvent>[])
          event.id: event,
        ..._googleEdits,
      };
      return wire.Calendar(events: events.values.nonNulls.toList());
    }
    if (_usesReplayCalendar) return sampleCalendar;
    return wire.Calendar(events: _ownEvents ?? const []);
  }

  bool get calendarConnected => _calendarConnected;
  String? calendarError;

  String? _cursor;
  String? get lastServerCheck => _cursor;
  Timer? _timer;
  Timer? _episodeListRetry;
  Duration? _pollInterval;
  bool _foreground = true;
  StreamSubscription<void>? _shareSubscription;
  Future<void> _queue = Future<void>.value();
  Future<void> _calendarQueue = Future<void>.value();
  Future<void>? _sync;
  String? _calendarFingerprint;
  bool _calendarFingerprintDirty = false;
  bool _calendarConnected = false;
  wire.Calendar? _initialCalendar;
  bool _inboxChanged = false;
  bool _disposed = false;

  Iterable<wire.Episode> get orderedEpisodes => episodes.values.toList()
    ..sort(
      (a, b) =>
          DateTime.parse(b.sharedAt).compareTo(DateTime.parse(a.sharedAt)),
    );

  List<wire.Card> cardsFor(wire.Episode episode) => [
    for (final id in episode.cardIds.take(2))
      if (cards[id] case final card? when card.episodeId == episode.episodeId)
        card,
  ];

  String? get currentOrderId {
    final id =
        _lastIntake ??
        accepted.lastOrNull ??
        orderedEpisodes
            .where(
              (e) =>
                  e.status != wire.EpisodeStatus.CLOSED &&
                  !_doneOrders.contains(e.episodeId),
            )
            .firstOrNull
            ?.episodeId;
    return _doneOrders.contains(id) ? null : id;
  }

  /// The user has seen an order with nothing to prepare: Main shows the upload box again.
  Future<void> finishOrder(String episodeId) async {
    _doneOrders.add(episodeId);
    if (_lastIntake == episodeId) _lastIntake = null;
    _change();
    try {
      await _serialize(_save);
    } catch (_) {
      refreshError = '확인 상태를 저장하지 못했어요.';
      _change();
    }
  }

  // The household's order history, newest first (for Main's recent memories).
  List<wire.EpisodeListEpisode> get recentHistory =>
      _episodeHistory.values.toList()..sort(
        (a, b) =>
            DateTime.parse(b.sharedAt).compareTo(DateTime.parse(a.sharedAt)),
      );

  wire.Episode? get mainMemory => episodes[_mainMemoryId];
  List<String> get mainMemoryCardIds =>
      _episodeHistory[_mainMemoryId]?.cardIds ??
      mainMemory?.cardIds ??
      const [];

  String? memoryStart(String episodeId, Iterable<String> cardIds) => cardIds
      .map((cardId) => _cardStarts[cardId]?.date)
      .nonNulls
      .where((date) => date.episodeId == episodeId && date.startsAt.isNotEmpty)
      .firstOrNull
      ?.startsAt;

  List<wire.Card> get mainMemoryCards => [
    for (final id in mainMemoryCardIds) ?_mainMemoryCards[id],
  ];

  Future<void> acknowledgeMemory() async {
    _mainMemoryId = null;
    _mainMemoryCards.clear();
    _change();
    try {
      await _serialize(_save);
    } catch (_) {
      refreshError = '확인 상태를 저장하지 못했어요.';
      _change();
    }
  }

  List<Uint8List> orderImages(String episodeId) =>
      _captures[episodeId] ?? [?_orderShots[episodeId]];

  Future<void> _keepShot(String episodeId, Uint8List image) async {
    try {
      final codec = await ui.instantiateImageCodec(
        image,
        targetWidth: _shotWidth,
      );
      final frame = await codec.getNextFrame();
      final png = await frame.image.toByteData(format: ui.ImageByteFormat.png);
      if (png == null || _disposed) return;
      _orderShots
        ..remove(episodeId)
        ..[episodeId] = png.buffer.asUint8List();
      while (_orderShots.length > _keptShots) {
        _orderShots.remove(_orderShots.keys.first);
      }
      await store.write(
        _orderShotsKey,
        jsonEncode({
          for (final MapEntry(:key, :value) in _orderShots.entries)
            key: base64Encode(value),
        }),
      );
    } catch (_) {
      // A memory without its screenshot shows the order summary only.
    }
  }

  bool isSharedOrder(String id) => id == _lastIntake || accepted.contains(id);

  List<wire.Card> get activeCards => [
    for (final episode in orderedEpisodes)
      if (episode.status != wire.EpisodeStatus.CLOSED) ...cardsFor(episode),
  ];

  List<MemoryDate> get memoryDates => [
    for (final row in _episodeHistory.values)
      if (row.status == wire.EpisodeStatus.CLOSED && row.cardIds.isNotEmpty)
        // A closed card cannot be fetched again. When this device never saw
        // the card, the order's share date marks the memory; a card seen
        // without a time (held) has no day.
        ?_memoryDate(row),
  ];

  MemoryDate? _memoryDate(wire.EpisodeListEpisode row) {
    final seen = row.cardIds.map((id) => _cardStarts[id]?.date).nonNulls;
    if (seen.isEmpty) {
      return (
        episodeId: row.episodeId,
        cardId: row.cardIds.first,
        startsAt: row.sharedAt,
      );
    }
    return seen.where((date) => date.startsAt.isNotEmpty).firstOrNull;
  }

  bool stopPending(String cardId) => _pendingStops.containsKey(cardId);
  bool stopUncertain(String cardId) => _uncertainStops.contains(cardId);
  bool get canControl => !stale;

  Future<void> start() async {
    _shareSubscription = platform?.sharesChanged.listen((_) {
      _inboxChanged = true;
      unawaited(sync());
    });
    try {
      await _restore();
    } catch (_) {
      restoreError = '저장된 정보를 불러오지 못했어요.';
    }
    if (_disposed) return;
    starting = false;
    if (step == SetupStep.ready) _requestNotificationPermission();
    _change();
    await Future.wait([resendCalendar(), sync()]);
    final recover = recoverImages;
    if (!_disposed && step == SetupStep.ready && recover != null) {
      await _chooseImages(recover);
    }
  }

  bool get _hasActiveWork =>
      sharingExample ||
      queuedShares > 0 ||
      accepted.isNotEmpty ||
      episodes.values.any(
        (episode) =>
            episode.status == wire.EpisodeStatus.RECEIVED ||
            episode.status == wire.EpisodeStatus.READING ||
            (episode.status != wire.EpisodeStatus.CLOSED &&
                cardsFor(episode).length < episode.cardIds.length) ||
            // The first card may follow the initial item projection.
            (const {
                  wire.EpisodeStatus.JUDGED,
                  wire.EpisodeStatus.NOTIFIED,
                }.contains(episode.status) &&
                episode.cardIds.isEmpty &&
                _sharedRecently(episode)),
      ) ||
      cards.values.any(_cardIsActive);

  // A judged order that produces no card must not keep fast polling forever.
  bool _sharedRecently(wire.Episode episode) {
    final shared = DateTime.tryParse(episode.sharedAt);
    return shared != null &&
        DateTime.now().toUtc().difference(shared.toUtc()) <
            const Duration(minutes: 2);
  }

  bool _cardIsActive(wire.Card card) =>
      episodes[card.episodeId]?.status != wire.EpisodeStatus.CLOSED;

  void _schedulePoll() {
    if (starting || step != SetupStep.ready) return;
    final interval = _foreground && _hasActiveWork
        ? _activePollInterval
        : _idlePollInterval;
    if (_pollInterval == interval) return;
    _timer?.cancel();
    _pollInterval = interval;
    _timer = Timer.periodic(interval, (_) => unawaited(sync()));
  }

  void setForeground(bool foreground) {
    if (_disposed || _foreground == foreground) return;
    _foreground = foreground;
    _schedulePoll();
    if (foreground && !starting) {
      unawaited(resendCalendar());
      unawaited(sync());
    }
  }

  Future<void> _restore() async {
    final saved = firstRun ? null : await store.read(_setupKey);
    if (saved != null) {
      final setup = jsonDecode(saved) as Map<String, dynamic>;
      household = setup['household'] as String?;
      step = SetupStep.values.byName(setup['step'] as String);
      _calendarConnected = setup['calendarConnected'] as bool? ?? false;
      householdTypes.addAll((setup['types'] as List<dynamic>).cast<String>());
      // An older calendar checkpoint already had a household but no code step.
      if (step == SetupStep.calendar && household != null) {
        step = SetupStep.household;
      }
      if (step == SetupStep.connection || step == SetupStep.household) {
        connectionCode = await store.read(_connectionKey);
        if (connectionCode?.isEmpty == true) connectionCode = null;
      }
    } else if (configuredHousehold != null && !firstRun) {
      household = configuredHousehold;
      step = SetupStep.ready;
    }
    if (!browserPreview) {
      api.token = await store.read(_serverTokenKey) ?? api.token;
    }
    if (household == null) return;
    try {
      final shots = await store.read(_orderShotsKey);
      if (shots != null) {
        for (final MapEntry(:key, :value)
            in (jsonDecode(shots) as Map<String, dynamic>).entries) {
          _orderShots[key] = base64Decode(value as String);
        }
      }
    } catch (_) {
      // Unreadable screenshots are dropped; memories show the order summary.
    }
    if (!_usesReplayCalendar) {
      final own = await store.read(_ownCalendarKey);
      if (own != null) _ownEvents = wire.calendarFromJson(own).events;
    }
    if (_calendarConnected) {
      final edits = await store.read(_googleEditsKey);
      if (edits != null) {
        _googleEdits = (jsonDecode(edits) as Map<String, dynamic>).map(
          (id, value) => MapEntry(
            id,
            value == null
                ? null
                : _readGoogleEdit(value as Map<String, dynamic>),
          ),
        );
      }
    }
    final cached = await store.read(_snapshotKey);
    if (cached == null) return;
    final value = jsonDecode(cached) as Map<String, dynamic>;
    final memoryId = value['mainMemoryId'] as String?;
    for (final data in value['mainMemoryCards'] as List<dynamic>? ?? const []) {
      final card = wire.Card.fromJson(data as Map<String, dynamic>);
      if (card.episodeId == memoryId) _mainMemoryCards[card.cardId] = card;
    }
    if (demoPreview) {
      // A preview peer can restart with the same IDs. Confirm the saved
      // memory against fresh episode history before showing it.
      final sharedAt = value['mainMemorySharedAt'] as String?;
      if (memoryId != null && sharedAt != null) {
        _savedPreviewMemory = (episodeId: memoryId, sharedAt: sharedAt);
      }
      _restoreCardStarts(value);
      return;
    }
    for (final data
        in (value['episodes'] as List<dynamic>).cast<Map<String, dynamic>>()) {
      final episode = wire.Episode.fromJson(data);
      if (episode.householdId == household) {
        episodes[episode.episodeId] = episode;
      }
    }
    for (final data
        in (value['cards'] as List<dynamic>).cast<Map<String, dynamic>>()) {
      final card = wire.Card.fromJson(data);
      cards[card.cardId] = card;
    }
    _cursor = value['cursor'] as String?;
    _mainMemoryId = memoryId;
    _lastIntake = value['lastIntake'] as String?;
    _doneOrders
      ..clear()
      ..addAll((value['doneOrders'] as List<dynamic>? ?? const []).cast());
    for (final data in value['episodeHistory'] as List<dynamic>? ?? const []) {
      final row = wire.EpisodeListEpisode.fromJson(
        data as Map<String, dynamic>,
      );
      _episodeHistory[row.episodeId] = row;
    }
    _restoreCardStarts(value);
    // Migrate dates already supplied by the Server in older snapshots.
    for (final card in cards.values) {
      _recordStart(card, episodes[card.episodeId]?.sharedAt);
    }
    cards.removeWhere(
      (_, card) =>
          episodes[card.episodeId]?.status == wire.EpisodeStatus.CLOSED,
    );
    accepted.addAll((value['accepted'] as List<dynamic>).cast<String>());
    final started = value['started'] as Map<String, dynamic>;
    for (final entry in started.entries) {
      _startedTasks[entry.key] = (entry.value as List<dynamic>)
          .cast<String>()
          .toSet();
    }
    final stops = value['stops'] as Map<String, dynamic>;
    for (final entry in stops.entries) {
      _pendingStops[entry.key] = (entry.value as List<dynamic>)
          .cast<String>()
          .toSet();
      _uncertainStops.add(entry.key);
    }
    final outbox = value['notifications'] as Map<String, dynamic>;
    _notifications.addAll(
      outbox.map(
        (key, value) => MapEntry(key, (value as List<dynamic>).cast<String>()),
      ),
    );
  }

  void _restoreCardStarts(Map<String, dynamic> value) {
    for (final entry in (value['cardStarts'] as List<dynamic>? ?? const [])) {
      final fields = entry as List<dynamic>;
      final sharedAt = fields.length > 3 ? fields[3] as String? : null;
      if (demoPreview && sharedAt == null) continue;
      final date = (
        episodeId: fields[0] as String,
        cardId: fields[1] as String,
        startsAt: fields[2] as String,
      );
      _cardStarts[date.cardId] = (date: date, sharedAt: sharedAt);
    }
  }

  Future<void> _saveSetup({SetupStep? nextStep, bool? calendarConnected}) =>
      store.write(
        _setupKey,
        jsonEncode({
          'household': household,
          'step': (nextStep ?? step).name,
          'calendarConnected': calendarConnected ?? _calendarConnected,
          'types': householdTypes.toList(),
        }),
      );

  Future<void> _save() => store.write(
    _snapshotKey,
    jsonEncode({
      'cursor': _cursor,
      'mainMemoryId': _mainMemoryId,
      'mainMemorySharedAt': mainMemory?.sharedAt,
      'mainMemoryCards': _mainMemoryCards.values
          .map((card) => card.toJson())
          .toList(),
      'accepted': accepted.toList(),
      'lastIntake': _lastIntake,
      'doneOrders': _doneOrders.toList(),
      'episodes': episodes.values.map((episode) => episode.toJson()).toList(),
      'episodeHistory': _episodeHistory.values
          .map((row) => row.toJson())
          .toList(),
      'cards': cards.values.map((card) => card.toJson()).toList(),
      'cardStarts': _cardStarts.values
          .map(
            (record) => [
              record.date.episodeId,
              record.date.cardId,
              record.date.startsAt,
              record.sharedAt,
            ],
          )
          .toList(),
      'started': _startedTasks.map(
        (card, tasks) => MapEntry(card, tasks.toList()),
      ),
      'stops': _pendingStops.map((key, value) => MapEntry(key, value.toList())),
      'notifications': _notifications,
    }),
  );

  Future<void> _serialize(Future<void> Function() work) {
    final next = _queue.then((_) async {
      if (!_disposed) await work();
    });
    _queue = next.then<void>((_) {}, onError: (Object _, StackTrace _) {});
    return next;
  }

  Future<void> submitHousehold(Set<String> types) async {
    if (busy || types.isEmpty) return;
    await _setup(() async {
      if (household == null) {
        final created = await api.createHousehold(
          wire.HouseholdCreate(householdTypes: types.toList()),
        );
        household = created.householdId;
        connectionCode = created.hubApiKey;
        await store.write(_connectionKey, created.hubApiKey);
        await _saveSetup();
      }
      final profile = await api.profile(
        household!,
        wire.Profile(householdTypes: types.toList()),
      );
      householdTypes
        ..clear()
        ..addAll(profile.householdTypes);
      step = connectionCode == null ? SetupStep.devices : SetupStep.connection;
      await _saveSetup();
      unawaited(resendCalendar(selected: _initialCalendar));
      _initialCalendar = null;
    });
  }

  Future<void> completeConnection() async {
    if (busy) return;
    await _setup(() async {
      step = SetupStep.devices;
      await _saveSetup();
      await store.write(_connectionKey, '');
      connectionCode = null;
    });
  }

  Future<void> updateHousehold(Set<String> types) async {
    if (busy || types.isEmpty) return;
    await _setup(() async {
      final profile = await api.profile(
        household!,
        wire.Profile(householdTypes: types.toList()),
      );
      householdTypes
        ..clear()
        ..addAll(profile.householdTypes);
      await _saveSetup();
    });
  }

  Future<void> startSetup() async {
    if (busy || step != SetupStep.welcome) return;
    await _setup(() async {
      await _saveSetup(nextStep: SetupStep.calendar);
      step = SetupStep.calendar;
    });
  }

  Future<void> finishCalendar({required bool connect}) async {
    final reader = readCalendar;
    if (busy || step != SetupStep.calendar || (connect && reader == null)) {
      return;
    }
    await _setup(() async {
      calendarError = null;
      wire.Calendar? calendar;
      if (connect && reader != null) {
        try {
          calendar = await reader(interactive: true);
        } catch (error) {
          calendarError = switch (error) {
            GoogleSignInException(code: GoogleSignInExceptionCode.canceled) =>
              null,
            GoogleSignInException() || GoogleAuthorizationException() =>
              'Google에 연결하지 못했어요. 건너뛰고 나중에 캘린더에서 연결할 수 있어요.',
            _ => _calendarSyncError,
          };
          return;
        }
      }
      await _saveSetup(
        nextStep: SetupStep.household,
        calendarConnected: calendar != null,
      );
      if (calendar != null) {
        _googleCalendar = _initialCalendar = calendar;
      }
      _calendarConnected = calendar != null;
      step = SetupStep.household;
    });
  }

  Future<void> connectGoogle() async {
    if (busy || _calendarConnected) return;
    await _setup(() async {
      final reader = readCalendar;
      if (reader == null) throw StateError('Calendar unavailable');
      final calendar = await reader(interactive: true);
      await _saveSetup(calendarConnected: true);
      _googleCalendar = calendar;
      _calendarConnected = true;
      _calendarCheckedAt = null;
      await resendCalendar(selected: calendar);
    });
    if (setupError case final error?) {
      calendarError = error;
      _change();
    }
  }

  Future<void> disconnectGoogle() async {
    if (busy || !_calendarConnected) return;
    await _setup(() async {
      await _queueCalendar(() async {
        await disconnectCalendar?.call();
        await _saveGoogleEdits({});
        _googleEdits = {};
        _googleCalendar = null;
        _calendarConnected = false;
        _calendarCheckedAt = null;
        await _saveSetup();
      });
      if (!_usesReplayCalendar) await sync();
      await resendCalendar();
    });
    if (setupError case final error?) {
      calendarError = error;
      _change();
    }
  }

  Future<void> resendCalendar({wire.Calendar? selected}) =>
      _syncCalendar(selected: selected);

  Future<void> _queueCalendar(Future<void> Function() work) {
    final next = _calendarQueue.then((_) async {
      if (!_disposed) await work();
    });
    _calendarQueue = next.then<void>(
      (_) {},
      onError: (Object _, StackTrace _) {},
    );
    return next;
  }

  Future<void> _syncCalendar({wire.Calendar? selected, DateTime? serverTime}) {
    final id = household;
    if (starting || _disposed || id == null) return Future<void>.value();
    // A full replacement must follow any older read already in flight.
    return _queueCalendar(() async {
      try {
        if (!_calendarConnected) {
          if (_usesReplayCalendar) {
            await _sendCalendar(id, displayCalendar, sample: true);
          } else {
            final now = serverTime ?? _serverNow;
            if (now == null) return;
            await _syncOwnCalendar(id, now);
          }
        } else if (serverTime == null) {
          if (readCalendar case final reader?) {
            _googleCalendar = selected ?? await reader(interactive: false);
            await _sendCalendar(id, _googleCalendarToSend());
          }
        } else {
          // A restart with a failed Google read must not replace the Server list with an empty one.
          if (_googleCalendar == null || !_calendarCheckDue(serverTime)) return;
          await _reconcileCalendar(
            id,
            _googleCalendarToSend(),
            sendChanges: true,
          );
        }
        calendarError = null;
      } catch (error) {
        calendarError = _error(
          error,
          showsSampleCalendar ? '예시 일정을 보내지 못했어요.' : _calendarSyncError,
        );
      }
      _change();
    });
  }

  /// Seeds the calendar from the demo home on first use, then sends the next 14 days again when the Server holds
  /// other ids or times (for example after a demo reset). Checked at most once per idle poll of Server time.
  Future<void> _syncOwnCalendar(String id, DateTime now) async {
    if (_ownEvents == null) {
      _ownEvents = demoHomeCalendar(await _readHomePlan(), now);
      await _saveOwnCalendar();
      _change();
    }
    if (!_calendarCheckDue(now)) return;
    final send = wire.Calendar(events: calendarToSend(_ownEvents!, now));
    await _reconcileCalendar(id, send);
  }

  bool _calendarCheckDue(DateTime now) {
    final checked = _calendarCheckedAt;
    if (checked != null && now.difference(checked).abs() < _idlePollInterval) {
      return false;
    }
    _calendarCheckedAt = now;
    return true;
  }

  wire.Calendar _googleCalendarToSend() => wire.Calendar(
    events: calendarToSend(displayCalendar.events, DateTime.now()),
  );

  Future<void> _reconcileCalendar(
    String id,
    wire.Calendar send, {
    bool sendChanges = false,
  }) async {
    wire.CalendarState? stored;
    try {
      stored = await api.calendarState(id);
    } on AppApiException catch (error) {
      if (!const {404, 405, 501}.contains(error.status)) rethrow;
    }
    if (stored != null && !sameCalendar(stored.events, send.events)) {
      await _sendCalendar(id, send, force: true);
    } else if (stored == null || sendChanges) {
      await _sendCalendar(id, send);
    }
  }

  Future<void> _saveOwnCalendar() => store.write(
    _ownCalendarKey,
    jsonEncode(wire.Calendar(events: _ownEvents ?? const []).toJson()),
  );

  wire.CalendarEvent _readGoogleEdit(Map<String, dynamic> json) {
    final event = wire.CalendarEvent.fromJson(json);
    if (json['allDay'] != true) return event;
    return GoogleCalendarEvent(
      id: event.id,
      title: event.title,
      start: event.start,
      end: event.end,
      allDay: true,
    );
  }

  Future<void> _saveGoogleEdits(Map<String, wire.CalendarEvent?> edits) =>
      store.write(
        _googleEditsKey,
        jsonEncode(
          edits.map(
            (id, event) => MapEntry(
              id,
              event == null
                  ? null
                  : {
                      ...event.toJson(),
                      if (event is GoogleCalendarEvent && event.allDay)
                        'allDay': true,
                    },
            ),
          ),
        ),
      );

  Future<void> _editGoogleCalendar(
    void Function(Map<String, wire.CalendarEvent?>) edit,
  ) {
    final householdId = household;
    if (householdId == null || busy) return Future<void>.value();
    return _queueCalendar(() async {
      if (!_calendarConnected) return;
      try {
        final edits = {..._googleEdits};
        edit(edits);
        await _saveGoogleEdits(edits);
        _googleEdits = edits;
        // Until the first Google read succeeds, the phone has only the edits.
        if (_googleCalendar != null) {
          await _sendCalendar(householdId, _googleCalendarToSend());
          calendarError = null;
        }
      } catch (error) {
        calendarError = _error(error, '일정을 보내지 못했어요.');
      }
      _change();
    });
  }

  /// Adds an event, or replaces the one with [id], and sends the next 14 days to the Server.
  Future<void> saveEvent({
    String? id,
    required String title,
    required DateTime start,
    required DateTime end,
  }) {
    final startsAt = seoulIso(start);
    final endsAt = seoulIso(end);
    if (_calendarConnected) {
      return _editGoogleCalendar((edits) {
        final previous = displayCalendar.events
            .where((event) => event.id == id)
            .firstOrNull;
        final eventId =
            id ??
            '$_phoneEventPrefix${DateTime.now().microsecondsSinceEpoch}-${Random.secure().nextInt(1 << 32)}';
        final allDay =
            previous is GoogleCalendarEvent &&
            previous.allDay &&
            startsAt.endsWith('T00:00:00+09:00') &&
            endsAt.endsWith('T00:00:00+09:00');
        edits[eventId] = allDay
            ? GoogleCalendarEvent(
                id: eventId,
                title: title.trim(),
                start: startsAt,
                end: endsAt,
                allDay: true,
              )
            : wire.CalendarEvent(
                id: eventId,
                title: title.trim(),
                start: startsAt,
                end: endsAt,
              );
      });
    }
    return _editOwnCalendar((events) {
      final event = wire.CalendarEvent(
        id: id ?? 'u${DateTime.now().microsecondsSinceEpoch}',
        title: title.trim(),
        start: startsAt,
        end: endsAt,
      );
      final index = events.indexWhere((e) => e.id == event.id);
      if (index < 0) {
        events.add(event);
      } else {
        events[index] = event;
      }
    });
  }

  Future<void> deleteEvent(String id) {
    if (_calendarConnected) {
      return _editGoogleCalendar((edits) {
        if (id.startsWith(_phoneEventPrefix)) {
          edits.remove(id);
        } else {
          edits[id] = null;
        }
      });
    }
    return _editOwnCalendar((events) => events.removeWhere((e) => e.id == id));
  }

  Future<void> _editOwnCalendar(void Function(List<wire.CalendarEvent>) edit) {
    final id = household;
    if (!ownsCalendar || id == null) return Future<void>.value();
    final events = [...?_ownEvents];
    edit(events);
    _ownEvents = events;
    _change();
    return _queueCalendar(() async {
      try {
        await _saveOwnCalendar();
        final now = _serverNow ?? DateTime.now();
        await _sendCalendar(
          id,
          wire.Calendar(events: calendarToSend(events, now)),
          force: true,
        );
        _calendarCheckedAt = now;
        calendarError = null;
      } catch (error) {
        calendarError = _error(error, '일정을 보내지 못했어요.');
      }
      _change();
    });
  }

  /// Leaves [deviceId] out of SPIRA, or brings it back. Later orders follow the stored list.
  Future<void> toggleExclusion(String deviceId) async {
    final id = household;
    if (id == null || exclusionPending != null) return;
    final next = {...excludedDevices};
    if (!next.remove(deviceId)) next.add(deviceId);
    exclusionPending = deviceId;
    exclusionError = null;
    _change();
    try {
      final stored = await api.exclusions(id, next);
      excludedDevices
        ..clear()
        ..addAll(stored.deviceIds);
    } on AppApiException catch (error) {
      exclusionError = const {404, 405, 501}.contains(error.status)
          ? '아직 이 서버에서는 바꿀 수 없어요'
          : '기기 설정을 바꾸지 못했어요.';
    } catch (_) {
      exclusionError = '기기 설정을 바꾸지 못했어요.';
    }
    exclusionPending = null;
    _change();
  }

  /// The household types as the Server stores them (the demo reset puts them back). Read at most once per idle
  /// poll; a Server without the route keeps the saved types.
  Future<void> _readProfile(String id, DateTime now) async {
    final last = _profileReadAt;
    if (last != null && now.difference(last).abs() < _idlePollInterval) return;
    _profileReadAt = now;
    try {
      final profile = await api.readProfile(id);
      final types = profile.householdTypes.toSet();
      if (!_disposed && !setEquals(types, householdTypes)) {
        householdTypes
          ..clear()
          ..addAll(types);
        await _saveSetup();
        _change();
      }
    } on AppApiException {
      // A Server without the route keeps the saved types.
    }
    try {
      final stored = (await api.readExclusions(id)).deviceIds.toSet();
      if (!_disposed &&
          exclusionPending == null &&
          !setEquals(stored, excludedDevices)) {
        excludedDevices
          ..clear()
          ..addAll(stored);
        _change();
      }
    } on AppApiException {
      // A Server without the route has no exclusions.
    }
  }

  Future<void> _sendCalendar(
    String id,
    wire.Calendar calendar, {
    bool sample = false,
    bool force = false,
  }) async {
    // The peer replaces the list, so event order alone is immaterial.
    final events =
        calendar.events.map((event) => jsonEncode(event.toJson())).toList()
          ..sort();
    final fingerprint = sha256
        .convert(utf8.encode(jsonEncode(events)))
        .toString();
    final key = _calendarKey;
    // A local preview peer may have restarted with the same address.
    final firstSampleSync =
        sample && _usesReplayCalendar && _calendarFingerprint == null;
    final previous = _calendarFingerprint ?? await store.read(key);
    if (_disposed || (sample && !showsSampleCalendar)) return;
    if (force || firstSampleSync || previous != fingerprint) {
      await api.calendar(id, calendar);
      _calendarFingerprintDirty = true;
    }
    _calendarFingerprint = fingerprint;
    if (_calendarFingerprintDirty) {
      await store.write(key, fingerprint);
      _calendarFingerprintDirty = false;
    }
  }

  Future<void> finishDevices() async {
    if (busy) return;
    await _setup(() async {
      await _saveSetup(nextStep: SetupStep.ready);
      step = SetupStep.ready;
    });
    if (step == SetupStep.ready) {
      _requestNotificationPermission();
      await sync();
    }
  }

  void _requestNotificationPermission() {
    unawaited(
      platform?.requestNotificationPermission().catchError((Object _) {}),
    );
  }

  Future<void> _setup(Future<void> Function() work) async {
    setupError = null;
    busy = true;
    _change();
    try {
      await work();
    } catch (error) {
      setupError = _error(error, '설정을 저장하지 못했어요. 다시 시도해 주세요.');
    } finally {
      busy = false;
      _change();
    }
  }

  Future<void> useToken(String token) async {
    api.token = token;
    needsToken = false;
    _change();
    unawaited(sync());
    unawaited(resendCalendar());
    if (!browserPreview) await store.write(_serverTokenKey, token);
  }

  Future<void> sync() {
    if (starting || _disposed) return Future<void>.value();
    return _sync ??= _serialize(() async {
      if (step != SetupStep.ready) return;
      do {
        _inboxChanged = false;
        await _upload();
        await _refresh();
      } while (_inboxChanged && !_disposed);
    }).whenComplete(() => _sync = null);
  }

  Future<void> _upload() async {
    final platform = this.platform;
    if (platform == null) return;
    final id = household!;
    try {
      final inbox = await platform.inbox(_scope);
      queuedShares = inbox.orders.length;
      if (queuedShares == 0) uploadDeferred = false;
      shareIssue = inbox.issue;
      uploadError = null;
      _change();
      // A share can launch the App before its demo calendar has been synced.
      if (queuedShares > 0 &&
          !_usesReplayCalendar &&
          !_calendarConnected &&
          !refreshed) {
        await _refresh();
        if (_disposed) return;
      }
      for (final order in inbox.orders) {
        final ShareReceipt receipt;
        try {
          receipt = await api.share(id, order);
        } on AppApiException catch (error) {
          if (error.code != wire.ErrorCode.INVALID_IMAGE) rethrow;
          await platform.discardInvalid(_scope, order.sourceId);
          queuedShares--;
          shareIssue = 'rejected';
          _change();
          continue;
        }
        // Persist the receipt before allowing Android to discard the images.
        final episodeId = receipt.accepted.episodeId;
        final showIntake = receipt.isNew || !episodes.containsKey(episodeId);
        _recordReceipt(episodeId, const [], showIntake: showIntake);
        await _save();
        final images = <Uint8List>[];
        if (showIntake) {
          for (final image in order.images) {
            try {
              images.add(await image.readAsBytes());
            } on FileSystemException {
              // The upload is already accepted even if its local preview is gone.
            }
          }
        }
        await platform.acknowledge(_scope, order.sourceId, episodeId);
        if (images.isNotEmpty) {
          _captures[episodeId] = images;
          unawaited(_keepShot(episodeId, images.first));
        }
        queuedShares--;
        _change();
      }
      uploadDeferred = false;
    } catch (error) {
      uploadDeferred = queuedShares > 0 && isServerUnavailable(error);
      if (!uploadDeferred) {
        uploadError = _error(error, '주문을 보내지 못했어요. 다시 시도해 주세요.');
      }
    }
  }

  Future<void> shareExample() async {
    if (!canShareExample) return;
    sharingExample = true;
    exampleShareError = null;
    _change();
    try {
      await _serialize(() async {
        final asset = await rootBundle.load('assets/example-order.png');
        final image = Uint8List.sublistView(asset);
        final random = Random.secure();
        final share = _exampleShare ??= (
          sourceId:
              'preview_${base64UrlEncode(List.generate(12, (_) => random.nextInt(256)))}',
          sharedAt: DateTime.now().toUtc().toIso8601String(),
        );
        final receipt = await api.shareExample(
          household!,
          share.sourceId,
          share.sharedAt,
          image,
        );
        _exampleShare = null;
        final episodeId = receipt.accepted.episodeId;
        _recordReceipt(episodeId, [image], showIntake: receipt.isNew);
        _change();
        await _save();
        await _refresh();
      });
    } catch (error) {
      exampleShareError = _error(error, '예시 주문을 보내지 못했어요. 다시 시도해 주세요.');
    } finally {
      sharingExample = false;
      _change();
    }
  }

  Future<void> chooseOrderImages() async {
    if (pickImages case final pick?) await _chooseImages(pick);
  }

  Future<void> _chooseImages(GalleryPicker pick) async {
    if (pickingImages || _gallery != null) return;
    pickingImages = true;
    galleryError = null;
    _change();
    try {
      final images = await pick();
      if (images.isEmpty || _disposed) return;
      if (images.length > 3) throw const GalleryException('사진을 1~3장 골라 주세요.');
      final random = Random.secure();
      _gallery = (
        sourceId:
            'gallery_${base64UrlEncode(List.generate(12, (_) => random.nextInt(256)))}',
        sharedAt: DateTime.now().toUtc().toIso8601String(),
        images: images,
      );
      await _sendSelection();
    } on GalleryException catch (error) {
      galleryError = error.message;
    } catch (_) {
      galleryError = '선택한 사진을 열 수 없어요. 다시 골라 주세요.';
    } finally {
      pickingImages = false;
      _change();
    }
  }

  Future<void> retryGallery() async {
    if (pickingImages || _gallery == null) return;
    pickingImages = true;
    galleryError = null;
    _change();
    try {
      await _sendSelection();
    } finally {
      pickingImages = false;
      _change();
    }
  }

  void discardGallery() {
    if (pickingImages) return;
    _gallery = null;
    galleryError = null;
    _change();
  }

  Future<void> _sendSelection() => _serialize(() async {
    final selection = _gallery;
    if (selection == null) return;
    try {
      final receipt = await api.shareGallery(
        household!,
        selection.sourceId,
        selection.sharedAt,
        selection.images,
      );
      _gallery = null;
      _recordReceipt(
        receipt.accepted.episodeId,
        selection.images.map((image) => image.bytes).toList(),
      );
      _change();
      await _save();
      await _refresh();
    } catch (error) {
      if (error is AppApiException &&
          error.code == wire.ErrorCode.INVALID_IMAGE) {
        _gallery = null;
      }
      galleryError = _error(error, '주문을 보내지 못했어요. 다시 시도해 주세요.');
    }
  });

  void _recordReceipt(
    String episodeId,
    List<Uint8List> images, {
    bool showIntake = true,
  }) {
    accepted.add(episodeId);
    if (!showIntake) return;
    _lastIntake = episodeId;
    _mainMemoryId = null;
    _mainMemoryCards.clear();
    _captures.clear();
    if (images.isNotEmpty) {
      _captures[episodeId] = images;
      unawaited(_keepShot(episodeId, images.first));
    }
  }

  void _recordStart(wire.Card card, String? sharedAt) {
    final startsAt = card.startsAt;
    if (startsAt != null) DateTime.parse(startsAt);
    _cardStarts[card.cardId] = (
      date: (
        episodeId: card.episodeId,
        cardId: card.cardId,
        // A held card has been seen without an execution date.
        startsAt: startsAt ?? '',
      ),
      sharedAt: sharedAt,
    );
  }

  Future<Map<String, wire.EpisodeListEpisode>?> _listEpisodes(String id) async {
    if (_episodeListRetry != null) return null;
    final listed = <String, wire.EpisodeListEpisode>{};
    String? before;
    try {
      do {
        final list = await api.episodes(id, before: before);
        for (final row in list.episodes) {
          DateTime.parse(row.sharedAt);
          listed[row.episodeId] = row;
        }
        final next = list.nextBefore;
        if (next != null &&
            before != null &&
            !DateTime.parse(next).isBefore(DateTime.parse(before))) {
          throw const FormatException('Episode history did not advance');
        }
        before = next;
      } while (before != null);
    } on AppApiException catch (error) {
      if (!const {404, 405, 501}.contains(error.status)) rethrow;
      if (!_disposed) {
        _episodeListRetry = Timer(_idlePollInterval * 2, () {
          _episodeListRetry = null;
        });
      }
      return null;
    }
    return listed;
  }

  Future<void> _refresh() async {
    final id = household!;
    DateTime? calendarTime;
    DateTime? profileTime;
    try {
      final cursor = _cursor;
      var poll = await api.cards(id, since: cursor);
      final rewound =
          cursor != null &&
          DateTime.parse(poll.serverTime).isBefore(DateTime.parse(cursor));
      final reconcile = cursor != null && (rewound || stale);
      final open = reconcile ? await api.cards(id) : null;
      if (rewound) poll = open!;
      final serverTime = DateTime.parse(poll.serverTime);
      final returnedOpenIds = open?.cards.map((card) => card.cardId).toSet();

      final cardUpdates = rewound
          ? poll.cards
          : [...?open?.cards, ...poll.cards];
      final serverList = await _listEpisodes(id);
      final listed =
          serverList ??
          {
            if (!rewound)
              for (final row in _episodeHistory.values)
                if (row.status == wire.EpisodeStatus.CLOSED) row.episodeId: row,
          };
      final details = (await Future.wait(
        {
          ?listed.values.firstOrNull?.episodeId,
          ...accepted,
          if (_lastIntake != null &&
              (serverList == null || listed.containsKey(_lastIntake)))
            _lastIntake!,
          for (final row in (serverList ?? _episodeHistory).values)
            if (row.status != wire.EpisodeStatus.CLOSED) row.episodeId,
          if (serverList == null) ...{
            for (final card in [...cards.values, ...cardUpdates])
              card.episodeId,
            for (final episode in episodes.values)
              if (episode.status != wire.EpisodeStatus.CLOSED)
                episode.episodeId,
            ?_mainMemoryId,
          },
        }.map((episodeId) async {
          try {
            final episode = await api.episode(episodeId);
            if (episode.episodeId != episodeId || episode.householdId != id) {
              throw const FormatException('Wrong episode');
            }
            DateTime.parse(episode.sharedAt);
            return episode;
          } on AppApiException catch (error) {
            if (error.status == 404 &&
                !(serverList?.containsKey(episodeId) ?? false)) {
              listed.remove(episodeId);
              return null;
            }
            rethrow;
          }
        }),
      )).whereType<wire.Episode>().toList();
      if (_disposed) return;
      for (final card in cardUpdates) {
        DateTime.parse(card.updatedAt);
        if (card.startsAt case final start?) DateTime.parse(start);
      }

      for (final episode in details) {
        final cardIds = episode.cardIds;
        // Archived cards disappear from episode detail. Keep their IDs for
        // episodes whose preparation was seen before the close.
        final seenCardIds =
            episode.status == wire.EpisodeStatus.CLOSED &&
                cardIds.isEmpty &&
                !rewound
            ? {
                ...?_episodeHistory[episode.episodeId]?.cardIds,
                for (final card in cardUpdates)
                  if (card.episodeId == episode.episodeId) card.cardId,
              }
            : cardIds;
        listed[episode.episodeId] = wire.EpisodeListEpisode(
          episodeId: episode.episodeId,
          cardIds: seenCardIds.toList(),
          itemCount: episode.itemCount,
          sharedAt: episode.sharedAt,
          status: episode.status,
        );
      }
      final latest = serverList == null
          ? (listed.values.toList()..sort(
                  (a, b) =>
                      DateTime.parse(b.sharedAt)
                          .compareTo(DateTime.parse(a.sharedAt)),
                ))
                .firstOrNull
                ?.episodeId
          : listed.values.firstOrNull?.episodeId;
      final orderId = _lastIntake ?? latest;
      final order = listed[orderId];
      final hasClosedCard =
          order != null &&
          order.status == wire.EpisodeStatus.CLOSED &&
          order.cardIds.isNotEmpty;
      if (_savedPreviewMemory case final saved?) {
        if (hasClosedCard &&
            saved.episodeId == orderId &&
            saved.sharedAt == order.sharedAt) {
          _mainMemoryId = saved.episodeId;
        }
        _savedPreviewMemory = null;
      }
      if (rewound || _mainMemoryId != orderId || !hasClosedCard) {
        _mainMemoryId = null;
        _mainMemoryCards.clear();
      }
      if (!rewound &&
          hasClosedCard &&
          _episodeHistory[orderId]?.status != wire.EpisodeStatus.CLOSED &&
          (cards.values.any((card) => card.episodeId == orderId) ||
              (episodes[orderId]?.status != wire.EpisodeStatus.CLOSED &&
                  episodes.containsKey(orderId) &&
                  cardUpdates.any((card) => card.episodeId == orderId)))) {
        _mainMemoryId = orderId;
        _closedRationaleId = null;
        // Closed episodes no longer carry card bodies. Keep the last received
        // lines for Main's unacknowledged sheet.
        for (final card in cards.values.where(
          (card) => card.episodeId == orderId,
        )) {
          _mainMemoryCards[card.cardId] = card;
        }
      }
      final currentCards = {
        for (final row in listed.values)
          for (final cardId in row.cardIds) cardId: row,
      };
      if (rewound) {
        cards.clear();
        _cardStarts.clear();
        _startedTasks.clear();
        _rationales.clear();
      }
      for (final card in cardUpdates) {
        final row = currentCards[card.cardId];
        if (row == null || row.episodeId != card.episodeId) continue;
        final previous = cards[card.cardId];
        if (previous != null &&
            DateTime.parse(card.updatedAt)
                .isBefore(DateTime.parse(previous.updatedAt))) {
          continue;
        }
        _recordStart(card, row.sharedAt);
        if (row.status == wire.EpisodeStatus.CLOSED) {
          if (card.episodeId == _mainMemoryId) {
            final saved = _mainMemoryCards[card.cardId];
            if (saved == null ||
                !DateTime.parse(card.updatedAt)
                    .isBefore(DateTime.parse(saved.updatedAt))) {
              _mainMemoryCards[card.cardId] = card;
            }
          }
          continue;
        }
        cards[card.cardId] = card;
        _confirmControls(card);
        if (platform != null && card.notify) {
          _notifications[jsonEncode([card.cardId, card.updatedAt])] = [
            '준비 카드',
            card.text,
          ];
        }
      }

      cards.removeWhere((id, card) {
        final row = currentCards[id];
        return row?.episodeId != card.episodeId ||
            row?.status == wire.EpisodeStatus.CLOSED ||
            (returnedOpenIds != null &&
                !returnedOpenIds.contains(id) &&
                !poll.cards.any((update) => update.cardId == id));
      });
      _pendingLines.removeWhere((key, _) => !cards.containsKey(key.$1));
      _pendingStops.removeWhere((id, _) => !cards.containsKey(id));
      _uncertainStops.retainAll(cards.keys.toSet());
      controlErrors.removeWhere((id, _) => !cards.containsKey(id));
      _startedTasks.removeWhere((id, _) => !cards.containsKey(id));
      _notifications.removeWhere((key, _) {
        final pair = jsonDecode(key) as List<dynamic>;
        return pair.first == 'read_failed'
            ? !listed.containsKey(pair.last)
            : !currentCards.containsKey(pair.first);
      });
      _cardStarts.removeWhere((id, record) {
        final row = currentCards[id];
        return row == null ||
            row.episodeId != record.date.episodeId ||
            (record.sharedAt != null && row.sharedAt != record.sharedAt);
      });
      _rationales.removeWhere(
        (id, _) =>
            id != _mainMemoryId &&
            (!listed.containsKey(id) ||
                (listed[id]!.status == wire.EpisodeStatus.CLOSED &&
                    listed[id]!.cardIds.isEmpty)),
      );
      _captures.removeWhere(
        (id, _) =>
            id != _lastIntake &&
            !listed.containsKey(id) &&
            !accepted.contains(id),
      );
      if (!listed.containsKey(_lastIntake) && !accepted.contains(_lastIntake)) {
        _lastIntake = null;
      }
      _episodeHistory
        ..clear()
        ..addAll(listed);
      episodes.clear();
      for (final episode in details) {
        episodes[episode.episodeId] = episode;
        accepted.remove(episode.episodeId);
        if (platform != null &&
            episode.status == wire.EpisodeStatus.READ_FAILED) {
          _notifications[jsonEncode(['read_failed', episode.episodeId])] = [
            '주문을 읽지 못했어요',
            '읽지 못했어요. 다시 보내 주세요',
          ];
        }
      }

      final previousCursor = _cursor;
      _cursor = poll.serverTime;
      try {
        await _save();
      } catch (_) {
        _cursor = previousCursor;
        rethrow;
      }
      stale = false;
      refreshed = true;
      serverUnavailable = false;
      refreshError = null;
      final intake = _lastIntake;
      if (intake != null && episodes.containsKey(intake)) {
        final status = episodes[intake]!.status;
        if (status == wire.EpisodeStatus.RECEIVED ||
            status == wire.EpisodeStatus.READING) {
          unawaited(_loadRationale(intake));
        }
      }
      for (final card in activeCards) {
        if (!isMemory(card)) unawaited(_loadRationale(card.episodeId));
      }
      if (_mainMemoryId case final memoryId?
          when memoryId != _closedRationaleId) {
        unawaited(_loadRationale(memoryId, closed: true));
      }
      for (final row in recentHome) {
        if (pastEpisode(row.episodeId) == null ||
            (row.cardId != null && rationaleFor(row.episodeId) == null)) {
          unawaited(_readPast(row.episodeId, memory: row.cardId != null));
        }
      }
      _serverNow = profileTime = serverTime;
      if (_calendarConnected || !_usesReplayCalendar) {
        calendarTime = serverTime;
      }
    } catch (error) {
      stale = true;
      serverUnavailable = isServerUnavailable(error);
      refreshError = serverUnavailable
          ? null
          : _error(error, '새로 불러오지 못했어요. 다시 시도해 주세요.');
    }
    _change();
    if (!fixture && profileTime != null) await _readProfile(id, profileTime);
    if (calendarTime != null) await _syncCalendar(serverTime: calendarTime);
    await _deliverNotifications();
  }

  void _confirmControls(wire.Card card) {
    for (final line in card.lines) {
      if (_hasStarted(line.state) || line.endState != null) {
        _startedTasks.putIfAbsent(card.cardId, () => {}).add(line.taskId);
      }
    }
    final awaiting = _pendingStops[card.cardId];
    if (card.stopped &&
        awaiting != null &&
        awaiting.every(
          (id) => card.lines.any(
            (line) => line.taskId == id && line.endState != null,
          ),
        )) {
      _pendingStops.remove(card.cardId);
      _uncertainStops.remove(card.cardId);
    }
    _pendingLines.removeWhere((key, request) {
      if (key.$1 != card.cardId) return false;
      if (card.stopped) return true;
      final line = card.lines
          .where((line) => line.taskId == request.taskId)
          .firstOrNull;
      if (!request.turningOn) return line?.state == wire.LineState.OFF;
      if (line != null) return line.state != wire.LineState.OFF;
      return card.lines.any(
        (replacement) =>
            replacement.text == request.text &&
            !request.previousTasks.contains(replacement.taskId) &&
            replacement.state != wire.LineState.OFF,
      );
    });
  }

  Future<void> _deliverNotifications() async {
    final platform = this.platform;
    if (platform == null) return;
    final sent = <String>[];
    for (final entry in _notifications.entries) {
      try {
        if (await platform.notify(
          _scope,
          entry.key,
          entry.value.first,
          entry.value.last,
        )) {
          sent.add(entry.key);
        }
      } catch (_) {
        // Keep the notification queued for the next foreground refresh.
      }
    }
    if (sent.isEmpty) return;
    _notifications.removeWhere((key, _) => sent.contains(key));
    try {
      await _save();
    } catch (_) {
      // Android retains its own notification key across restarts.
    }
  }

  static bool _hasStarted(wire.LineState state) => switch (state) {
    wire.LineState.RUNNING ||
    wire.LineState.DONE ||
    wire.LineState.PARTIAL ||
    wire.LineState.USER_CHANGED ||
    wire.LineState.UNKNOWN => true,
    _ => false,
  };

  (String, String) _taskKey(wire.Card card, wire.LineElement line) =>
      (card.cardId, line.taskId);

  // Line off works until the line ends (a started line is cancelled with restore);
  // line on only before it starts (contract: line_on after start is 409 line_started).
  bool canSwitch(wire.Card card, wire.LineElement line) =>
      canControl &&
      episodes[card.episodeId]?.status != wire.EpisodeStatus.CLOSED &&
      !card.stopped &&
      !isMemory(card) &&
      !stopPending(card.cardId) &&
      line.endState == null &&
      switch (line.state) {
        wire.LineState.HELD ||
        wire.LineState.SCHEDULED ||
        wire.LineState.BLOCKED => true,
        wire.LineState.FAILED => lineStarted(card, line),
        wire.LineState.OFF => !lineStarted(card, line),
        final state => _hasStarted(state),
      };

  bool lineStarted(wire.Card card, wire.LineElement line) =>
      (_startedTasks[card.cardId]?.contains(line.taskId) ?? false) ||
      // Off and failed can hide a dispatch. A non-blocked execution is
      // either a confirmed start or an uncertain start that forbids line on.
      (_rationales[card.episodeId]?.executions.any(
            (result) =>
                result.taskId == line.taskId &&
                result.status != wire.ExecutionStatus.BLOCKED,
          ) ??
          false);

  Future<void> stop(wire.Card card) async {
    if (!canControl ||
        episodes[card.episodeId]?.status == wire.EpisodeStatus.CLOSED ||
        card.stopped ||
        isMemory(card) ||
        !card.buttons.contains(wire.CardButton.STOP)) {
      return;
    }
    if (stopPending(card.cardId) && !_uncertainStops.remove(card.cardId)) {
      return;
    }
    _pendingStops.putIfAbsent(
      card.cardId,
      () => {
        for (final line in card.lines)
          if (line.endState == null &&
              (_startedTasks[card.cardId]?.contains(line.taskId) ?? false))
            line.taskId,
      },
    );
    controlErrors.remove(card.cardId);
    _change();
    await _serialize(() async {
      try {
        final latest = cards[card.cardId] ?? card;
        final awaiting = _pendingStops[card.cardId];
        if (latest.stopped || awaiting == null) return;
        awaiting.addAll(
          latest.lines
              .where(
                (line) =>
                    line.endState == null &&
                    (_startedTasks[card.cardId]?.contains(line.taskId) ??
                        false),
              )
              .map((line) => line.taskId),
        );
        await _save();
        await api.react(
          card.cardId,
          wire.Reaction(reaction: wire.ReactionEnum.STOP),
        );
      } catch (error) {
        if (error is AppApiException && error.status == 404) {
          _pendingStops.remove(card.cardId);
          _reactionUnavailable(card.cardId);
          await _save();
          return;
        }
        if (error is AppApiException && error.status < 500) {
          _pendingStops.remove(card.cardId);
        } else {
          _uncertainStops.add(card.cardId);
        }
        controlErrors[card.cardId] = _error(error, '중지 요청을 확인하지 못했어요.');
      }
      await _refresh();
    });
  }

  bool linePending(wire.Card card, wire.LineElement line) =>
      _pendingLines.containsKey(_taskKey(card, line));

  Future<void> switchLine(wire.Card card, wire.LineElement line) async {
    final key = _taskKey(card, line);
    if (!canSwitch(card, line) || _pendingLines.containsKey(key)) return;
    final turningOn = line.state == wire.LineState.OFF;
    _pendingLines[key] = (
      taskId: line.taskId,
      text: line.text,
      turningOn: turningOn,
      previousTasks: card.lines.map((entry) => entry.taskId).toSet(),
    );
    controlErrors.remove(card.cardId);
    _change();
    await _serialize(() async {
      var refresh = true;
      try {
        final current = cards[card.cardId];
        final matching = current?.lines
            .where((entry) => entry.taskId == line.taskId)
            .firstOrNull;
        if (current == null ||
            matching == null ||
            !canSwitch(current, matching) ||
            (matching.state == wire.LineState.OFF) != turningOn) {
          _pendingLines.remove(key);
          return;
        }
        await api.react(
          card.cardId,
          wire.Reaction(
            reaction: turningOn
                ? wire.ReactionEnum.LINE_ON
                : wire.ReactionEnum.LINE_OFF,
            taskId: line.taskId,
          ),
        );
      } catch (error) {
        if (error is AppApiException && error.status == 404) {
          _pendingLines.remove(key);
          _reactionUnavailable(card.cardId);
          refresh = false;
          return;
        }
        if (error is AppApiException &&
            error.status < 500 &&
            error.status != 408) {
          _pendingLines.remove(key);
          if (error.code == wire.ErrorCode.LINE_STARTED) {
            _startedTasks.putIfAbsent(card.cardId, () => {}).add(line.taskId);
            await _save();
          }
        }
        controlErrors[card.cardId] = _error(error, '준비 항목 변경을 확인하지 못했어요.');
      } finally {
        if (refresh) await _refresh();
      }
    });
  }

  void _reactionUnavailable(String cardId) {
    controlErrors[cardId] = '아직 이 서버에서는 끌 수 없어요';
    _change();
  }

  wire.Rationale? rationaleFor(String episodeId) =>
      _rationales[episodeId] ?? _pastRationales[episodeId];

  /// A past order's stored detail for the recent list (items), read once.
  wire.Episode? pastEpisode(String episodeId) =>
      episodes[episodeId] ?? _pastEpisodes[episodeId];

  final _pastEpisodes = <String, wire.Episode>{};
  final _pastRationales = <String, wire.Rationale>{};
  final _pastReads = <String>{};

  /// The recent list on Main: the latest memories, then orders without a card, three at most.
  List<({String episodeId, String? cardId, String at})> get recentHome {
    final memories = memoryDates.toList()
      ..sort((a, b) => b.startsAt.compareTo(a.startsAt));
    final ids = {for (final memory in memories) memory.episodeId};
    return [
      for (final memory in memories)
        (
          episodeId: memory.episodeId,
          cardId: memory.cardId,
          at: memory.startsAt,
        ),
      for (final row in recentHistory)
        if (!ids.contains(row.episodeId) &&
            row.status == wire.EpisodeStatus.CLOSED)
          (episodeId: row.episodeId, cardId: null, at: row.sharedAt),
    ].take(3).toList();
  }

  /// Reads a memory's order and rationale once, for its summary on Calendar.
  void preloadMemory(String episodeId) {
    if (pastEpisode(episodeId) != null && rationaleFor(episodeId) != null) {
      return;
    }
    unawaited(_readPast(episodeId, memory: true));
  }

  Future<void> _readPast(String id, {required bool memory}) async {
    if (!_pastReads.add(id)) return;
    try {
      final episode = await api.episode(id);
      if (_disposed || episode.householdId != household) return;
      _pastEpisodes[id] = episode;
      if (memory) _pastRationales[id] = await api.rationale(id);
      _change();
    } catch (_) {
      _pastReads.remove(id); // tried again on a later poll
    }
  }

  bool isMemory(wire.Card card) =>
      _rationales[card.episodeId]?.observations.any(
        (observation) =>
            observation.cardId == card.cardId && observation.verdict != null,
      ) ??
      false;

  Future<void> _loadRationale(String id, {bool closed = false}) =>
      _rationaleReads.putIfAbsent(id, () async {
        try {
          final result = await api.rationale(id);
          if (result.episodeId != id) {
            throw const FormatException('Wrong episode');
          }
          if (_disposed) return;
          if (closed
              ? _mainMemoryId == id
              : episodes.containsKey(id) &&
                    episodes[id]!.status != wire.EpisodeStatus.CLOSED) {
            _rationales[id] = result;
            if (closed &&
                mainMemoryCardIds.every(
                  (cardId) => result.observations.any(
                    (row) => row.cardId == cardId && row.verdict != null,
                  ),
                )) {
              _closedRationaleId = id;
            }
            _change();
          }
        } catch (_) {
          // The observation may arrive on a later poll.
        } finally {
          _rationaleReads.remove(id);
          if (!closed && !_disposed && _mainMemoryId == id) {
            unawaited(_loadRationale(id, closed: true));
          }
        }
      });

  Future<
    ({wire.Episode episode, wire.Rationale rationale, List<String> cardIds})
  >
  readMemory(String id) async {
    final (episode, rationale) = await (
      api.episode(id),
      api.rationale(id),
    ).wait;
    if (episode.householdId != household ||
        episode.episodeId != id ||
        rationale.episodeId != id ||
        episode.status != wire.EpisodeStatus.CLOSED) {
      throw const FormatException('Wrong episode');
    }
    return (
      episode: episode,
      rationale: rationale,
      cardIds: episode.cardIds.isEmpty
          ? _episodeHistory[id]?.cardIds ?? const []
          : episode.cardIds,
    );
  }

  String _error(Object error, String fallback) {
    if (error is AppApiException) {
      if (error.status == 401) {
        needsToken = true;
        return '서버 접속 토큰을 입력해 주세요.';
      }
      return switch (error.code) {
        wire.ErrorCode.LINE_STARTED => '이미 시작된 항목은 바꿀 수 없어요.',
        wire.ErrorCode.INVALID_IMAGE => '서버가 이미지를 읽을 수 없어요. 새 캡처를 공유해 주세요.',
        wire.ErrorCode.HOUSEHOLD_TYPES_INVALID => switch (error.reason) {
          final reason? when RegExp(r'[가-힣]').hasMatch(reason) => reason,
          _ => '함께 선택할 수 없는 가구 유형이에요.',
        },
        _ => fallback,
      };
    }
    return fallback;
  }

  void _change() {
    if (_disposed) return;
    _schedulePoll();
    notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _timer?.cancel();
    _episodeListRetry?.cancel();
    unawaited(_shareSubscription?.cancel());
    super.dispose();
  }
}
