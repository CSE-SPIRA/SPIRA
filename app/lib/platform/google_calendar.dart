import 'dart:convert';

import 'package:google_sign_in/google_sign_in.dart';
import 'package:http/http.dart' as http;

import '../contracts.dart' as wire;
import '../sample_calendar.dart' show calendarWindow;

typedef CalendarReader = Future<wire.Calendar> Function({
  required bool interactive,
});

class GoogleAuthorizationException implements Exception {
  const GoogleAuthorizationException(this.cause);

  final Object cause;
}

// Keep the source's date-only distinction for the agenda. The generated
// serializer still sends the contract's two offset timestamps to the Server.
class GoogleCalendarEvent extends wire.CalendarEvent {
  GoogleCalendarEvent({
    required super.id,
    required super.title,
    required super.start,
    required super.end,
    required this.allDay,
  });

  final bool allDay;
}

const _calendarScopes = [
  'https://www.googleapis.com/auth/calendar.events.readonly',
];

class GoogleCalendarReader {
  GoogleCalendarReader(this.serverClientId);

  final String serverClientId;
  Future<void>? _initialization;
  GoogleSignInAuthorizationClient? _accountAuthorization;

  Future<void> _initialize() => _initialization ??= GoogleSignIn.instance
      .initialize(serverClientId: serverClientId);

  Future<void> disconnect() async {
    await _initialize();
    await GoogleSignIn.instance.disconnect();
    _accountAuthorization = null;
  }

  Future<wire.Calendar> call({required bool interactive}) async {
    final signIn = GoogleSignIn.instance;
    final GoogleSignInAuthorizationClient authClient;
    final GoogleSignInClientAuthorization authorization;
    try {
      await _initialize();
      // Keep reads in this session on the account selected in the chooser.
      // After a restart Android remembers the default account.
      authClient = interactive
          ? (await signIn.authenticate()).authorizationClient
          : _accountAuthorization ?? signIn.authorizationClient;
      final grant = interactive
          ? await authClient.authorizeScopes(_calendarScopes)
          : await authClient.authorizationForScopes(_calendarScopes);
      if (grant == null) throw StateError('Calendar authorization unavailable');
      authorization = grant;
      if (interactive) _accountAuthorization = authClient;
    } on GoogleSignInException {
      rethrow;
    } catch (error) {
      throw GoogleAuthorizationException(error);
    }
    final now = DateTime.now().toUtc();
    final end = now.add(calendarWindow);
    final events = <wire.CalendarEvent>[];
    String? page;
    final client = http.Client();
    try {
      do {
        final request =
            http.Request(
                'GET',
                Uri.https(
                  'www.googleapis.com',
                  '/calendar/v3/calendars/primary/events',
                  {
                    'timeMin': now.toIso8601String(),
                    'timeMax': end.toIso8601String(),
                    'singleEvents': 'true',
                    'fields': 'nextPageToken,items(id,summary,start,end)',
                    'pageToken': ?page,
                  },
                ),
              )
              ..followRedirects = false
              ..headers['Authorization'] =
                  'Bearer ${authorization.accessToken}';
        final response = await client
            .send(request)
            .then(http.Response.fromStream)
            .timeout(const Duration(seconds: 25));
        if (response.statusCode != 200) {
          if (response.statusCode == 401) {
            await authClient.clearAuthorizationToken(
              accessToken: authorization.accessToken,
            );
          }
          throw StateError('Calendar unavailable');
        }
        final result =
            jsonDecode(utf8.decode(response.bodyBytes)) as Map<String, dynamic>;
        for (final item
            in (result['items'] as List? ?? const [])
                .cast<Map<String, dynamic>>()) {
          final start = item['start'] as Map<String, dynamic>;
          final end = item['end'] as Map<String, dynamic>;
          events.add(
            GoogleCalendarEvent(
              id: item['id'] as String,
              title: item['summary'] as String? ?? '',
              start: _timestamp(start),
              end: _timestamp(end),
              allDay: start['dateTime'] == null && end['dateTime'] == null,
            ),
          );
        }
        page = result['nextPageToken'] as String?;
      } while (page != null);
      return wire.Calendar(events: events);
    } on GoogleSignInException {
      // Token invalidation follows a failed calendar read.
      throw StateError('Calendar unavailable');
    } finally {
      client.close();
    }
  }

  // The household calendar contract uses Asia/Seoul for date-only occurrences.
  String _timestamp(Map<String, dynamic> value) =>
      value['dateTime'] as String? ?? '${value['date']}T00:00:00+09:00';
}
