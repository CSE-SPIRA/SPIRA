import asyncio
import hashlib
from base64 import urlsafe_b64encode
from contextlib import suppress
from urllib.parse import parse_qs, urlsplit

import httpx

from spira_simulator.spotify import SCOPES, Spotify, authorization_url, shorten_query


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


def test_shorten_query():
    assert shorten_query("아이들이 함께 부를 수 있는 신나는 동요를 틀어 줘") == "신나는 동요"
    assert shorten_query("잔잔한 재즈를 재생해주세요!") == "잔잔한 재즈"
    assert shorten_query("  Play upbeat jazz, please ") == "upbeat jazz"


def test_mocked_tokens_playlist_first_then_kr_fallback_and_cache(tmp_path):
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
        assert request.url.params["market"] == "KR"
        if request.url.params["type"] == "playlist":
            assert request.url.params["q"] == text
            return httpx.Response(200, json={"playlists": {"items": [
                None, {"uri": "spotify:playlist:unavailable", "available_markets": []},
            ]}})
        assert request.url.params["type"] == "track,playlist"
        assert request.url.params["q"] == "신나는 동요"
        return httpx.Response(200, json={"tracks": {"items": [
            {"uri": "spotify:track:track1", "is_playable": False},
            {"uri": "spotify:track:track2", "is_playable": True},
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
            assert spotify.cache[text] == "spotify:track:track2"
            await spotify.play("sdk-device", spotify.cache[text])
            assert [request.method for request in requests] == ["POST", "POST", "GET", "GET", "PUT"]
            assert spotify.token_file.stat().st_mode & 0o777 == 0o600
            assert (tmp_path / ".gitignore").read_text() == "*\n"
            assert Spotify("client", tmp_path, client).authorized.is_set()
            spotify.submit(text)
            assert spotify.queue.empty()
            worker.cancel()
            with suppress(asyncio.CancelledError):
                await worker

    params = {}
    asyncio.run(exercise())


def test_loopback_callback_and_speaker_off_then_replay(tmp_path, monkeypatch):
    from pathlib import Path

    from fastapi.testclient import TestClient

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
        assert "spotify-connect" in client.get("/sim/viewer").text
        assert client.post(root + "/token", headers={"Origin": "http://bad.test"}).status_code == 403

        async def exchange(state, code, redirect):
            assert redirect == endpoint + root + "/callback"
            assert state in app.state.spotify.flow and code == "fake-code"
            app.state.spotify.authorized.set()

        monkeypatch.setattr(app.state.spotify, "exchange", exchange)
        text = "신나는 동요"
        app.state.spotify.cache[text] = "spotify:playlist:demo"
        response = client.get(root + "/connect", follow_redirects=False)
        state = parse_qs(urlsplit(response.headers["Location"]).query)["state"][0]
        params = {"state": state, "code": "fake-code"}
        assert "spira-spotify-ready" in client.get(root + "/callback", params=params).text
        assert client.get(root + "/state").json()["uri"] is None

        world = app.state.world
        target = "mqtt:speaker_01"
        world.command("play1", target, {"play_music": text}, {})
        playing = client.get(root + "/state").json()
        assert playing["uri"] == "spotify:playlist:demo"
        world.command("mute", target, {"percent": 0}, {})
        assert client.get(root + "/state").json() == {**playing, "volume": 0}
        world.command("off", target, {"power": False}, {})
        assert client.get(root + "/state").json()["uri"] is None
        world.command("play2", target, {"play_music": text}, {})
        replay = client.get(root + "/state").json()
        assert replay["uri"] == playing["uri"] and replay["revision"] != playing["revision"]
