import asyncio
import hashlib
import time
from base64 import urlsafe_b64encode
from contextlib import suppress
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi.testclient import TestClient

from spira_simulator.spotify import SCOPES, SearchResult, Spotify, authorization_url, shorten_query

TEXT = "아이들이 즐길 수 있는 신나는 동요"
SHORT_QUERY = "신나는 동요"


def test_pkce_url_and_scope():
    redirect = "http://127.0.0.1:8730/sim/spotify/callback"
    verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
    url = urlsplit(authorization_url("client", redirect, "test-state", verifier))
    query = parse_qs(url.query)
    assert (url.netloc, url.path) == ("accounts.spotify.com", "/authorize")
    assert query == {
        "client_id": ["client"], "response_type": ["code"], "redirect_uri": [redirect],
        "scope": [SCOPES], "state": ["test-state"], "code_challenge_method": ["S256"],
        "code_challenge": ["E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"],
    }


@pytest.mark.parametrize(("text", "expected"), [
    (TEXT, SHORT_QUERY),
    ("아이들이 따라 부를 수 있는 신나는 동요", SHORT_QUERY),
    ("가족 모임에 어울리는 따뜻한 음악", "따뜻한 음악"),
    ("어른들이 좋아하는 부드러운 음악", "부드러운 음악"),
    ("친구들과 함께하는 신나는 음악", "신나는 음악"),
    ("저녁 식사에 어울리는 편안한 어쿠스틱 팝 음악", "편안한 어쿠스틱 팝"),
    ("산책하며 들을 수 있는 경쾌한 라틴 음악", "경쾌한 라틴"),
    ("독서할 때 듣는 차분한 피아노 연주곡", "차분한 피아노 연주곡"),
    ("편안한 보사노바 분위기", "편안한 보사노바"),
    ("해질 무렵 즐길 수 있는 몽환적인 인디 음악", "몽환적인 인디"),
    ("어울리는 분위기", "분위기"),
    ("아이들이 함께 부를 수 있는 신나는 동요를 틀어 줘", SHORT_QUERY),
    ("잔잔한 재즈 음악", "잔잔한 재즈"),
    ("잔잔한 재즈를 재생해주세요!", "잔잔한 재즈"),
    ("집에서 듣기 좋은 편안한 클래식 음악을 틀어주세요", "편안한 클래식"),
    ("신나는 동요를 부탁드립니다", SHORT_QUERY),
    ("  Play upbeat jazz, please ", "upbeat jazz"),
])
def test_shorten_query(text, expected):
    assert shorten_query(text) == expected


def test_ranked_playlist_search(tmp_path):
    def mock(request):
        assert request.method == "GET" and request.url.path == "/v1/search"
        assert dict(request.url.params) == {"q": SHORT_QUERY, "type": "playlist", "market": "KR", "limit": "10"}
        return httpx.Response(200, json={"playlists": {"items": [
            {"uri": "spotify:playlist:slow", "name": "잔잔한 노래"},
            {"uri": "spotify:playlist:blocked", "name": SHORT_QUERY, "description": SHORT_QUERY,
             "available_markets": []},
            {"uri": "spotify:playlist:description", "name": "동요", "description": "신나는 동요 동요"},
            {"uri": "spotify:playlist:nameonly", "name": SHORT_QUERY},
            {"uri": "spotify:playlist:upbeat", "name": "신 나 는 · 동-요", "description": "신나는 노래"},
            {"uri": "spotify:playlist:tie", "name": "신나는 동요 모음", "description": "동요 모음"},
        ]}})

    result = mocked_search(tmp_path, TEXT, mock)
    assert result == SearchResult(SHORT_QUERY, "spotify:playlist:upbeat", "신 나 는 · 동-요")


def test_full_query_playlist_match_precedes_track_search(tmp_path):
    requests = []

    def mock(request):
        assert request.url.params["type"] == "playlist"
        query = request.url.params["q"]
        requests.append(query)
        name = "신나는 노래" if query == TEXT else "잔잔한 노래"
        return httpx.Response(200, json={"playlists": {"items": [
            {"uri": "spotify:playlist:demo", "name": name},
        ]}})

    assert mocked_search(tmp_path, TEXT, mock) == SearchResult(TEXT, "spotify:playlist:demo", "신나는 노래")
    assert requests == [SHORT_QUERY, TEXT]


@pytest.mark.parametrize("first_playlist_playable", [True, False])
def test_zero_score_does_not_select_unrelated_music(tmp_path, first_playlist_playable):
    requests = []

    def mock(request):
        kind, query = request.url.params["type"], request.url.params["q"]
        requests.append((kind, query))
        if kind == "playlist" and query == SHORT_QUERY:
            items = [None, {"uri": "spotify:playlist:empty", "name": SHORT_QUERY, "tracks": {"total": 0}}]
            if first_playlist_playable:
                items += [
                    {"uri": "spotify:playlist:first", "name": "클래식 모음"},
                    {"uri": "spotify:playlist:second", "name": "재즈 모음"},
                ]
        else:
            items = [{"uri": f"spotify:{kind}:other", "name": "클래식 모음"}]
        return httpx.Response(200, json={f"{kind}s": {"items": items}})

    result = mocked_search(tmp_path, TEXT, mock)
    assert requests == [("playlist", SHORT_QUERY), ("playlist", TEXT), ("track", SHORT_QUERY), ("track", TEXT)]
    assert result is None


def test_unchanged_short_query_is_searched_once_per_type(tmp_path):
    requests = []

    def mock(request):
        requests.append((request.url.params["type"], request.url.params["q"]))
        return httpx.Response(200, json={})

    assert mocked_search(tmp_path, SHORT_QUERY, mock) is None
    assert requests == [("playlist", SHORT_QUERY), ("track", SHORT_QUERY)]


def test_bad_query_advances_to_the_original_query(tmp_path, caplog):
    requests = []

    def mock(request):
        kind, query = request.url.params["type"], request.url.params["q"]
        requests.append((kind, query))
        if query == SHORT_QUERY:
            return httpx.Response(400, extensions={"reason_phrase": b"https://example.test/?token=mock-access"})
        if kind == "playlist":
            return httpx.Response(200, json={})
        return httpx.Response(200, json={"tracks": {"items": [
            {"uri": "spotify:track:demo", "name": SHORT_QUERY},
        ]}})

    assert mocked_search(tmp_path, TEXT, mock) == SearchResult(TEXT, "spotify:track:demo", SHORT_QUERY)
    assert requests == [("playlist", SHORT_QUERY), ("playlist", TEXT), ("track", TEXT)]
    assert caplog.messages == ["spotify: search failed: 400 Bad Request"]


@pytest.mark.parametrize(("failure", "message", "retry"), [
    (400, "spotify: search failed: 400 Bad Request", None),
    (429, "spotify: search failed: 429 Too Many Requests", 45),
    (503, "spotify: search failed: 503 Service Unavailable", 15),
    ("transport", "spotify: search failed: - ConnectError", 15),
    ("refresh", "spotify: token refresh failed: 400 Bad Request", 15),
])
def test_worker_logs_once_and_retries_transient_failures(tmp_path, caplog, failure, message, retry):
    requests = []

    def mock(request):
        requests.append(request.url.path)
        if failure == "transport":
            raise httpx.ConnectError("https://example.test/?token=mock-access")
        if failure == "refresh":
            return httpx.Response(400, json={"error": "invalid_client", "detail": "mock-refresh"})
        return httpx.Response(failure, headers={"Retry-After": "45"})

    async def exercise():
        async with httpx.AsyncClient(transport=httpx.MockTransport(mock)) as client:
            spotify = Spotify("client", tmp_path, client)
            if failure == "refresh":
                spotify.refresh_token = "mock-refresh"
            else:
                spotify.access_token = "mock-access"
                spotify.expires_at = float("inf")
            spotify.authorized.set()
            spotify.submit(SHORT_QUERY)
            started = time.monotonic()
            worker = asyncio.create_task(spotify.run())
            try:
                await asyncio.wait_for(spotify.queue.join(), timeout=1)
                assert not spotify.pending
                if retry is None:
                    assert spotify.cache == {SHORT_QUERY: None}
                    assert not spotify.retry_at
                else:
                    assert not spotify.cache
                    assert started + retry <= spotify.retry_at[SHORT_QUERY] <= time.monotonic() + retry
                spotify.submit(SHORT_QUERY)
                assert spotify.queue.empty()
            finally:
                worker.cancel()
                with suppress(asyncio.CancelledError):
                    await worker

    asyncio.run(exercise())
    assert requests == ["/api/token" if failure == "refresh" else "/v1/search"]
    assert caplog.messages == [message]


def test_transient_failure_retries_only_queries_not_rejected(tmp_path, caplog):
    requests = []

    def mock(request):
        kind, query = request.url.params["type"], request.url.params["q"]
        requests.append((kind, query))
        if query == SHORT_QUERY:
            return httpx.Response(400)
        if len(requests) == 2:
            return httpx.Response(503)
        return httpx.Response(200, json={"playlists": {"items": [
            {"uri": "spotify:playlist:demo", "name": SHORT_QUERY},
        ]}})

    async def exercise():
        async with httpx.AsyncClient(transport=httpx.MockTransport(mock)) as client:
            spotify = Spotify("client", tmp_path, client)
            spotify.access_token = "mock-access"
            spotify.expires_at = float("inf")
            with pytest.raises(httpx.HTTPStatusError, match="503"):
                await spotify.search(TEXT)
            assert await spotify.search(TEXT) == SearchResult(TEXT, "spotify:playlist:demo", SHORT_QUERY)

    asyncio.run(exercise())
    assert requests == [("playlist", SHORT_QUERY), ("playlist", TEXT), ("playlist", TEXT)]
    assert caplog.messages == ["spotify: search failed: 400 Bad Request"]


def mocked_search(tmp_path, text, mock):
    async def exercise():
        async with httpx.AsyncClient(transport=httpx.MockTransport(mock)) as client:
            spotify = Spotify("client", tmp_path, client)
            spotify.access_token = "mock-access"
            spotify.expires_at = float("inf")
            return await spotify.search(text)

    return asyncio.run(exercise())


def test_mocked_authorization_ranked_track_fallback_and_cache(tmp_path, caplog):
    caplog.set_level("INFO", logger="uvicorn.error")
    requests = []
    text = "우리 집에서 틀 신나는 동요를 재생해 주세요"

    def mock(request):
        requests.append(request)
        if request.url.path == "/api/token":
            data = parse_qs(request.content.decode())
            if data["grant_type"] == ["authorization_code"]:
                assert data["code"] == ["demo-code"]
                challenge = urlsafe_b64encode(hashlib.sha256(data["code_verifier"][0].encode()).digest())
                assert challenge.rstrip(b"=").decode() == params["code_challenge"][0]
                return httpx.Response(200, json={
                    "access_token": "mock-access", "refresh_token": "mock-refresh", "expires_in": 0,
                })
            assert data["refresh_token"] == ["mock-refresh"]
            return httpx.Response(200, json={"access_token": "mock-access", "expires_in": 3600})
        assert request.headers["Authorization"] == "Bearer mock-access"
        if request.method == "PUT":
            assert request.url.params["device_id"] == "sdk-device"
            assert request.read() == b'{"uris":["spotify:track:track2"]}'
            return httpx.Response(204)
        assert request.url.params["market"] == "KR" and request.url.params["limit"] == "10"
        if request.url.params["type"] == "playlist":
            return httpx.Response(200, json={"playlists": {"items": [
                None, {"uri": "spotify:playlist:unavailable", "available_markets": []},
                {"uri": "spotify:playlist:slow", "name": "잔잔한 재즈"},
            ]}})
        assert request.url.params["type"] == "track"
        name = "신나는\n동요" if request.url.params["q"] == text else "재즈"
        return httpx.Response(200, json={"tracks": {"items": [
            {"uri": "spotify:track:blocked", "name": SHORT_QUERY, "is_playable": False},
            {"uri": "spotify:track:track1", "name": "잔잔한 노래", "is_playable": True},
            {"uri": "spotify:track:track2", "name": name, "is_playable": True, "album": {"images": [
                {"width": 640, "height": 640, "url": "https://example.test/large"},
                {"width": 64, "height": 64, "url": "https://example.test/cover"},
                {"width": 64, "height": 63, "url": "https://example.test/too-small"},
                {"width": 64, "height": 64, "url": "http://example.test/insecure"},
            ]}},
        ]}})

    async def exercise():
        nonlocal params
        async with httpx.AsyncClient(transport=httpx.MockTransport(mock)) as client:
            spotify = Spotify("client", tmp_path, client)
            redirect = "http://127.0.0.1:8730/sim/spotify/callback"
            state, url = spotify.begin(redirect)
            params = parse_qs(urlsplit(url).query)
            spotify.submit(text)
            spotify.submit(text)
            worker = asyncio.create_task(spotify.run())
            await asyncio.sleep(0)
            assert not requests
            await spotify.exchange(state, "demo-code", redirect)
            await spotify.queue.join()
            result = spotify.cache[text]
            assert result == SearchResult(text, "spotify:track:track2", "신나는\n동요", "https://example.test/cover")
            await spotify.play("sdk-device", result.uri)
            assert [request.method for request in requests] == ["POST", "POST", "GET", "GET", "GET", "GET", "PUT"]
            assert [(request.url.params["type"], request.url.params["q"]) for request in requests[2:-1]] == [
                ("playlist", SHORT_QUERY), ("playlist", text), ("track", SHORT_QUERY), ("track", text),
            ]
            assert spotify.token_file.stat().st_mode & 0o777 == 0o600
            assert (tmp_path / ".gitignore").read_text() == "*\n"
            spotify.submit(text)
            assert spotify.queue.empty()
            assert [message for message in caplog.messages if message.startswith("spotify search:")] == [
                f"spotify search: query={text} picked={SHORT_QUERY}",
            ]
            worker.cancel()
            with suppress(asyncio.CancelledError):
                await worker

    params = {}
    asyncio.run(exercise())


def test_loopback_callback_and_speaker_off_then_replay(tmp_path, monkeypatch):
    from spira_simulator.api import create_app
    from spira_simulator.profile import load_profile

    endpoint = "http://127.0.0.1:8730"
    root = "/sim/spotify"
    profile = load_profile(Path(__file__).parent / "fixtures/demo_profile_553faf9.json")
    monkeypatch.setenv("SPOTIFY_CLIENT_ID", "mock-client")
    app = create_app(tmp_path / "world.db", profile=profile, broker_enabled=False)
    with TestClient(app, base_url=endpoint, client=("127.0.0.1", 12345)) as client:
        remote = TestClient(app, base_url="http://sim.test", client=("192.0.2.42", 12345))
        assert remote.get(root + "/connect").status_code == 404
        remote.close()
        viewer = client.get("/sim/viewer").raise_for_status().text
        assert 'id="spotify-connect"' in viewer
        assert 'aria-label="Spotify 스피커 켜기"' in viewer and '<svg viewBox="0 0 24 24"' in viewer
        assert 'id="spotify-status"' not in viewer
        assert client.post(root + "/token", headers={"Origin": "http://bad.test"}).status_code == 403

        async def exchange(state, code, redirect):
            assert redirect == endpoint + root + "/callback"
            assert state in app.state.spotify.flow and code == "fake-code"
            app.state.spotify.authorized.set()

        monkeypatch.setattr(app.state.spotify, "exchange", exchange)
        cover = "https://example.test/playlist-cover"
        app.state.spotify.cache[TEXT] = SearchResult(SHORT_QUERY, "spotify:playlist:demo", "신나는 동요 모음", cover)
        response = client.get(root + "/connect", follow_redirects=False)
        state = parse_qs(urlsplit(response.headers["Location"]).query)["state"][0]
        params = {"state": state, "code": "fake-code"}
        assert "spira-spotify-ready" in client.get(root + "/callback", params=params).text
        assert client.get(root + "/state").json()["uri"] is None

        world = app.state.world
        target = "mqtt:speaker_01"
        world.command("play1", target, {"play_music": TEXT}, {})
        playing = client.get(root + "/state").json()
        assert playing["uri"] == "spotify:playlist:demo"
        assert playing["query"] == SHORT_QUERY
        assert playing["name"] == "신나는 동요 모음"
        assert playing["cover_url"] == cover
        assert set(playing) == {"connected", "id", "volume", "revision", "uri", "query", "name", "cover_url"}
        fragment = client.get("/sim/viewer?fragment=true").raise_for_status().text
        assert "data-speaker-track=" in fragment and cover in fragment

        async def play(device_id, uri):
            assert (device_id, uri) == ("sdk-device", playing["uri"])

        monkeypatch.setattr(app.state.spotify, "play", play)
        headers = {"Origin": endpoint}
        assert client.post(root + "/play", headers=headers, json={
            "device_id": "sdk-device", "revision": playing["revision"],
        }).status_code == 204
        world.command("mute", target, {"percent": 0}, {})
        assert client.get(root + "/state").json() == {**playing, "volume": 0}
        world.command("off", target, {"power": False}, {})
        stopped = client.get(root + "/state").json()
        assert stopped["uri"] is stopped["query"] is stopped["name"] is stopped["cover_url"] is None
        world.command("play2", target, {"play_music": TEXT}, {})
        replay = client.get(root + "/state").json()
        assert replay["uri"] == playing["uri"] and replay["revision"] != playing["revision"]


@pytest.fixture
def speaker_client(tmp_path, monkeypatch):
    from spira_simulator.api import create_app
    from spira_simulator.profile import load_profile

    profile = load_profile(Path(__file__).parent / "fixtures/demo_profile_553faf9.json")
    monkeypatch.setenv("SPOTIFY_CLIENT_ID", "mock-client")
    app = create_app(tmp_path / "world.db", profile=profile, broker_enabled=False)
    origin = "http://127.0.0.1:8730"
    with TestClient(app, base_url=origin, client=("127.0.0.1", 12345), headers={"Origin": origin}) as client:
        app.state.spotify.cache[TEXT] = SearchResult(SHORT_QUERY, "spotify:playlist:demo", SHORT_QUERY)
        app.state.world.command("play1", "mqtt:speaker_01", {"play_music": TEXT}, {})
        yield client


def test_now_playing_requires_loopback_origin_and_valid_metadata(speaker_client):
    client = speaker_client
    path = "/sim/spotify/now-playing"
    track = {"name": "첫 곡", "artists": "지아, 친구들", "cover_url": "https://i.scdn.co/image/demo"}
    payload = {"revision": client.get("/sim/spotify/state").json()["revision"], "track": track}
    remote = TestClient(client.app, base_url=str(client.base_url), client=("192.0.2.42", 12345))
    assert remote.post(path, json=payload, headers=client.headers).status_code == 404
    remote.close()
    assert client.post(path, json=payload, headers={"Origin": "http://127.0.0.1:8733"}).status_code == 403
    for extra in (
        {"name": " "}, {"name": "x" * 513}, {"artists": "x" * 1025}, {"album": "Title"},
        {"cover_url": "http://i.scdn.co/image/demo"}, {"cover_url": "https://i.scdn.co.example.test/image/demo"},
        {"cover_url": "https://name@i.scdn.co/image/demo"}, {"cover_url": "https://i.scdn.co/" + "x" * 2048},
    ):
        assert client.post(path, json={**payload, "track": {**track, **extra}}).status_code == 422
    assert client.post(path, json={**payload, "revision": "x" * 129}).status_code == 422
    assert client.post(path, json={"revision": payload["revision"]}).status_code == 422
    assert client.app.state.spotify.now_playing is None


def test_now_playing_projection_clears_on_pause_revision_change_and_off(speaker_client):
    client = speaker_client
    service = "/sim/spotify"
    world = client.app.state.world
    target = "mqtt:speaker_01"
    track = {"name": "첫 곡", "artists": "지아, 친구들", "cover_url": "https://i.scdn.co/image/demo"}
    revision = client.get(service + "/state").json()["revision"]

    def publish(rev, metadata):
        return client.post(service + "/now-playing", json={"revision": rev, "track": metadata}).status_code

    def speaker_tile(fragment=True):
        response = client.get("/sim/viewer", params={"fragment": str(fragment).lower()}).raise_for_status()
        tile = next(tile for tile in response.context["tiles"] if tile["id"] == "speaker_01")
        assert ("data-now-playing=" in response.text) == ("now_playing" in tile)
        return tile

    assert publish(revision, track) == 204
    for fragment in (True, False):
        tile = speaker_tile(fragment)
        assert tile["now_playing"] == track
        assert tile["speaker_track"]["name"] == SHORT_QUERY
    world.command("mute", target, {"percent": 0}, {})
    assert speaker_tile()["now_playing"] == track
    assert publish(revision, None) == 204
    assert "now_playing" not in speaker_tile()
    assert publish(revision, track) == 204

    world.command("play2", target, {"play_music": "차분한 음악"}, {})
    assert "now_playing" not in speaker_tile()
    assert client.app.state.spotify.now_playing is None
    assert publish(revision, track) == 409
    next_revision = client.get(service + "/state").json()["revision"]
    assert publish(next_revision, track) == 204
    assert publish(revision, None) == 409
    assert speaker_tile()["now_playing"] == track
    world.command("off", target, {"power": False}, {})
    assert "now_playing" not in speaker_tile()
    assert client.app.state.spotify.now_playing is None
    off_revision = client.get(service + "/state").json()["revision"]
    assert publish(off_revision, track) == 409
