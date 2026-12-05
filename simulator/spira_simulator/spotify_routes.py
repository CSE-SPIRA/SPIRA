"""Loopback OAuth and playback routes for the standalone viewer."""

from secrets import compare_digest
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .spotify import speaker_desired

router = APIRouter(prefix="/sim/spotify")
CALLBACK = "/sim/spotify/callback"
COOKIE = "sim_spotify_state"
CALLBACK_PAGE = """<!doctype html><html lang="ko"><meta charset="utf-8">
<title>Spotify</title><p>{message}</p>
<script>if (window.opener) {{
  window.opener.postMessage("spira-spotify-{outcome}", window.location.origin);
  window.close();
}} else {{ window.location.replace("/sim/viewer"); }}</script>"""


def local_origin(request: Request) -> str | None:
    if request.client and request.client.host == "127.0.0.1" and request.url.hostname == "127.0.0.1":
        return f"http://127.0.0.1:{request.url.port or 80}"


def service(request: Request):
    spotify = request.app.state.spotify
    origin = local_origin(request)
    if not spotify or not origin:
        raise HTTPException(404)
    if request.method == "POST" and request.headers.get("origin") != origin:
        raise HTTPException(403)
    return spotify, origin


@router.get("/connect")
async def connect(request: Request):
    spotify, origin = service(request)
    state, url = spotify.begin(origin + CALLBACK)
    response = RedirectResponse(url, headers={"Referrer-Policy": "no-referrer"})
    response.set_cookie(COOKIE, state, max_age=600, path=CALLBACK, httponly=True, samesite="lax")
    return response


@router.get("/callback")
async def callback(request: Request, state: str = "", code: str = ""):
    spotify, origin = service(request)
    outcome = "failed"
    message = "Spotify 연결을 완료하지 못했어요."
    if code and state and compare_digest(state.encode(), request.cookies.get(COOKIE, "").encode()):
        try:
            await spotify.exchange(state, code, origin + CALLBACK)
            outcome, message = "ready", "Spotify를 연결했어요."
        except (httpx.HTTPError, OSError, ValueError, KeyError):
            pass
    response = HTMLResponse(
        CALLBACK_PAGE.format(outcome=outcome, message=message),
        headers={"Referrer-Policy": "no-referrer"},
    )
    response.delete_cookie(COOKIE, path=CALLBACK)
    return response


@router.get("/state")
async def state(request: Request):
    spotify, _origin = service(request)
    desired = speaker_desired(request.app.state.world)
    spotify.current_track(desired)
    spotify.submit(desired["text"])
    connected = spotify.authorized.is_set()
    result = spotify.cache.get(desired["text"]) if connected else None
    return {
        "connected": connected,
        "id": desired["id"], "volume": desired["volume"], "revision": desired["revision"],
        "uri": result.uri if result else None,
        "query": result.query if result else None,
        "name": result.name if result else None,
        "cover_url": result.cover_url if result else None,
    }


@router.post("/token")
async def token(request: Request):
    spotify, _origin = service(request)
    if not spotify.authorized.is_set():
        raise HTTPException(401)
    try:
        return {"access_token": await spotify.token()}
    except (httpx.HTTPError, OSError, ValueError, KeyError):
        raise HTTPException(503, "Spotify token unavailable") from None


class Playback(BaseModel):
    device_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,128}$")
    revision: str


@router.post("/play", status_code=204)
async def play(request: Request, playback: Playback):
    spotify, _origin = service(request)
    desired = speaker_desired(request.app.state.world)
    result = spotify.cache.get(desired["text"])
    if not result or playback.revision != desired["revision"]:
        raise HTTPException(409)
    try:
        await spotify.play(playback.device_id, result.uri)
    except (httpx.HTTPError, OSError, ValueError, KeyError):
        raise HTTPException(503, "Spotify playback unavailable") from None
    return Response(status_code=204)


class Track(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=512)
    artists: str = Field(max_length=1024)
    cover_url: str | None = Field(default=None, max_length=2048)

    @field_validator("cover_url")
    @classmethod
    def spotify_image(cls, value: str | None) -> str | None:
        if value is not None:
            address = urlsplit(value)
            if address.scheme != "https" or address.netloc.lower() not in {"i.scdn.co", "i.scdn.co:443"}:
                raise ValueError("Expected an HTTPS Spotify image URL")
        return value


class NowPlaying(BaseModel):
    model_config = ConfigDict(extra="forbid")

    revision: str = Field(min_length=1, max_length=128)
    track: Track | None


@router.post("/now-playing", status_code=204)
async def now_playing(request: Request, update: NowPlaying):
    spotify, _origin = service(request)
    world = request.app.state.world
    with world.store.lock:
        desired = speaker_desired(world)
        spotify.current_track(desired)
        if not desired["text"] or update.revision != desired["revision"]:
            raise HTTPException(409)
        spotify.now_playing = None if update.track is None else (update.revision, update.track.model_dump())
    return Response(status_code=204)
