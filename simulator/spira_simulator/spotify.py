"""The virtual speaker's Spotify Connect service."""

import asyncio
import hashlib
import logging
import re
import tempfile
import time
from base64 import urlsafe_b64encode
from collections.abc import Iterator
from pathlib import Path
from secrets import token_urlsafe
from typing import NamedTuple
from unicodedata import normalize
from urllib.parse import urlencode, urlsplit

import httpx

from .media_state import prepare_directory

log = logging.getLogger("uvicorn.error")
ACCOUNTS = "https://accounts.spotify.com"
API = "https://api.spotify.com/v1"
SCOPES = "streaming user-read-email user-read-private user-modify-playback-state user-read-playback-state"
URI = re.compile(r"spotify:(playlist|track):[A-Za-z0-9]+$")
WORDS = re.compile(r"[^\W_]+(?:[-'][^\W_]+)*", re.UNICODE)
FILLER = re.compile(
    r"(?:틀(?:어(?:줘(?:요)?|주세요)?|고)?|트는|재생(?:해(?:줘(?:요)?|주세요)?|할)?|"
    r"들려(?:줘(?:요)?|주세요)?|듣(?:고|기|는)|줘(?:요)?|주세요|합니다|"
    r"부탁(?:해(?:요)?|합니다|드려요|드립니다)?|어울리는|어울릴|즐기는|즐길|즐겨|"
    r"좋아하는|좋아할|함께하는|함께할|함께|따라|들을|부르는|부를|수|있는|play|please)"
)
PARTICLE = re.compile(r"^([가-힣]{2,}?)(?:으로|에서|에게|까지|부터|[을를이가와과에의])$")
GENERIC_NOUNS = {"분위기", "느낌", "스타일"}
DESCRIPTIVE_ENDINGS = tuple("은는한운란른픈쁜찬진된센큰긴쓴")


def shorten_query(text: str) -> str:
    stems = [PARTICLE.sub(r"\1", word) for word in WORDS.findall(normalize("NFKC", text))]
    words = [stem for stem in stems if stem not in GENERIC_NOUNS and not FILLER.fullmatch(stem.casefold())]
    if not words:
        return "분위기" if "분위기" in stems else ""
    # Keep the music noun after a mood, but drop it after a genre.
    if len(words) > 1 and words[-1] == "음악" and not words[-2].endswith(DESCRIPTIVE_ENDINGS):
        words.pop()
    for index in range(len(words) - 2, -1, -1):
        if words[index].endswith(DESCRIPTIVE_ENDINGS):
            return " ".join(words[index:])
    return " ".join(words[-2:])


def authorization_url(client_id: str, redirect_uri: str, state: str, verifier: str) -> str:
    challenge = urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
    return f"{ACCOUNTS}/authorize?" + urlencode({
        "client_id": client_id,
        "response_type": "code",
        "redirect_uri": redirect_uri,
        "scope": SCOPES,
        "state": state,
        "code_challenge_method": "S256",
        "code_challenge": challenge,
    })


def playable_items(payload: dict, kind: str) -> Iterator[dict]:
    for item in (payload.get(f"{kind}s") or {}).get("items") or ():
        if not isinstance(item, dict) or item.get("is_playable") is False or item.get("restrictions") or item.get("is_local"):
            continue
        markets = item.get("available_markets")
        size = item.get("items") or item.get("tracks") or {}
        if (markets is not None and "KR" not in markets and not item.get("is_playable")) or size.get("total") == 0:
            continue
        uri = item.get("uri")
        if isinstance(uri, str) and URI.fullmatch(uri) and uri.startswith(f"spotify:{kind}:"):
            yield item


def search_key(text: str) -> str:
    return "".join(char for char in normalize("NFKC", text).casefold() if char.isalnum())


def keyword_score(item: dict, keywords: set[str]) -> int:
    name = search_key(item.get("name") or "")
    description = search_key(item.get("description") or "")
    return sum(2 * (word in name) + (word in description) for word in keywords)


def search_cover(item: dict, kind: str) -> str | None:
    source = item.get("album") if kind == "track" else item
    covers = []
    for image in (source or {}).get("images") or ():
        if not isinstance(image, dict):
            continue
        width, height, url = image.get("width"), image.get("height"), image.get("url")
        if type(width) is not int or type(height) is not int or min(width, height) < 64 or not isinstance(url, str):
            continue
        try:
            address = urlsplit(url)
        except ValueError:
            continue
        if address.scheme == "https" and address.hostname and address.username is None:
            covers.append((width * height, url))
    return min(covers)[1] if covers else None


def log_search_failure(error: Exception):
    step, status, reason = "search", "-", type(error).__name__
    if isinstance(error, httpx.HTTPStatusError):
        if error.request.url.path == "/api/token":
            step = "token refresh"
        status = str(error.response.status_code)
        reason = httpx.codes.get_reason_phrase(error.response.status_code) or "HTTP error"
    log.warning("spotify: %s failed: %s %s", step, status, reason)


class SearchResult(NamedTuple):
    query: str
    uri: str
    name: str
    cover_url: str | None = None


class Spotify:
    def __init__(self, client_id: str, directory: Path, client: httpx.AsyncClient):
        self.client_id = client_id
        self.directory = directory
        self.token_file = directory / "spotify-refresh-token"
        self.client = client
        self.refresh_token = self.token_file.read_text(encoding="utf-8").strip() if self.token_file.is_file() else ""
        self.access_token = ""
        self.expires_at = 0.0
        self.flow: dict[str, tuple[str, str, float]] = {}
        self.lock = asyncio.Lock()
        self.queue: asyncio.Queue[str] = asyncio.Queue()
        self.pending: set[str] = set()
        self.cache: dict[str, SearchResult | None] = {}
        self.now_playing: tuple[str, dict[str, str | None]] | None = None
        self.retry_at: dict[str, float] = {}
        # Keep rejected candidates out of subsequent attempts for the same text.
        self.rejected_queries: dict[str, set[str]] = {}
        self.authorized = asyncio.Event()
        if self.refresh_token:
            self.authorized.set()

    def begin(self, redirect_uri: str) -> tuple[str, str]:
        now = time.monotonic()
        self.flow = {state: flow for state, flow in self.flow.items() if flow[2] > now}
        state, verifier = token_urlsafe(32), token_urlsafe(64)
        self.flow[state] = (verifier, redirect_uri, now + 600)
        return state, authorization_url(self.client_id, redirect_uri, state, verifier)

    async def exchange(self, state: str, code: str, redirect_uri: str):
        verifier, original_uri, deadline = self.flow.pop(state, ("", "", 0))
        if time.monotonic() >= deadline or original_uri != redirect_uri:
            raise ValueError("Spotify authorization expired")
        async with self.lock:
            await self._token_request({
                "grant_type": "authorization_code", "code": code,
                "redirect_uri": redirect_uri, "code_verifier": verifier,
            })

    def _save_refresh_token(self, token: str):
        prepare_directory(self.directory)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=self.directory, delete=False) as file:
            path = Path(file.name)
            try:
                file.write(token)
                file.close()
                path.replace(self.token_file)
            finally:
                path.unlink(missing_ok=True)
        self.refresh_token = token
        self.authorized.set()

    async def _token_request(self, fields: dict) -> str:
        response = await self.client.post(
            f"{ACCOUNTS}/api/token", data={"client_id": self.client_id, **fields},
        )
        if response.status_code == 400 and fields["grant_type"] == "refresh_token":
            if response.json().get("error") == "invalid_grant":
                self.refresh_token = self.access_token = ""
                self.token_file.unlink(missing_ok=True)
                self.authorized.clear()
        response.raise_for_status()
        payload = response.json()
        if refresh := payload.get("refresh_token"):
            self._save_refresh_token(refresh)
        self.access_token = payload["access_token"]
        self.expires_at = time.monotonic() + max(0, payload["expires_in"] - 30)
        return self.access_token

    async def token(self, rejected: str | None = None) -> str:
        async with self.lock:
            if self.access_token and self.access_token != rejected and time.monotonic() < self.expires_at:
                return self.access_token
            if not self.refresh_token:
                raise ValueError("Spotify access requires authorization")
            return await self._token_request({
                "grant_type": "refresh_token", "refresh_token": self.refresh_token,
            })

    async def _request(self, method: str, path: str, **kwargs) -> httpx.Response:
        token = await self.token()
        response = await self.client.request(
            method, API + path, headers={"Authorization": f"Bearer {token}"}, **kwargs,
        )
        if response.status_code == 401:
            token = await self.token(rejected=token)
            response = await self.client.request(
                method, API + path, headers={"Authorization": f"Bearer {token}"}, **kwargs,
            )
        return response

    async def search(self, text: str) -> SearchResult | None:
        shortened = shorten_query(text)
        queries = (shortened, text) if shortened and shortened != text else (text,)
        keywords = {search_key(word) for word in shortened.split()}
        rejected_queries = self.rejected_queries.get(text, set())
        for kind in ("playlist", "track"):
            for query in queries:
                if query in rejected_queries:
                    continue
                response = await self._request("GET", "/search", params={
                    "q": query, "market": "KR", "type": kind, "limit": 10,
                })
                try:
                    response.raise_for_status()
                except httpx.HTTPStatusError as error:
                    if not response.is_client_error or response.status_code == 429:
                        raise
                    log_search_failure(error)
                    rejected_queries.add(query)
                    self.rejected_queries[text] = rejected_queries
                    continue
                best, best_score = None, 0
                for item in playable_items(response.json(), kind):
                    result = SearchResult(query, item["uri"], item.get("name") or "", search_cover(item, kind))
                    score = keyword_score(item, keywords)
                    if score > best_score:
                        best, best_score = result, score
                if best is not None:
                    return best
        return None

    def submit(self, text: str):
        if text.strip() and text not in self.pending and text not in self.cache and time.monotonic() >= self.retry_at.get(text, 0):
            self.pending.add(text)
            self.queue.put_nowait(text)

    async def run(self):
        while True:
            await self.authorized.wait()
            text = await self.queue.get()
            try:
                await self.authorized.wait()
                result = await self.search(text)
                self.cache[text] = result
                if result is not None:
                    log.info(
                        "spotify search: query=%s picked=%s",
                        " ".join(result.query.split()), " ".join(result.name.split()),
                    )
                self.retry_at.pop(text, None)
                self.rejected_queries.pop(text, None)
            except (httpx.HTTPError, OSError, ValueError, KeyError, TypeError, AttributeError) as error:
                log_search_failure(error)
                retry = 15
                if isinstance(error, httpx.HTTPStatusError) and error.response.status_code == 429:
                    seconds = error.response.headers.get("retry-after", "")
                    if seconds.isdecimal():
                        retry = max(retry, int(seconds))
                self.retry_at[text] = time.monotonic() + retry if self.authorized.is_set() else 0
            finally:
                self.pending.discard(text)
                self.queue.task_done()

    async def play(self, device_id: str, uri: str):
        playback = {"uris": [uri]} if uri.startswith("spotify:track:") else {"context_uri": uri}
        response = await self._request("PUT", "/me/player/play", params={"device_id": device_id}, json=playback)
        response.raise_for_status()

    def current_track(self, desired: dict) -> dict[str, str | None] | None:
        if self.now_playing is not None:
            revision, track = self.now_playing
            if desired["text"] and revision == desired["revision"]:
                return track
            self.now_playing = None


def speaker_desired(world) -> dict:
    with world.store.lock:
        for target, device in world.devices.items():
            if device.device_type != "speaker" or "play_music" not in device.properties:
                continue
            state = world.store.state(target)
            values, revisions = state["values"], state["revisions"]
            text = values.get("play_music")
            return {
                "id": device.logical_id,
                "text": text if values.get("power") is not False and text and text.strip() else "",
                "volume": values.get("percent", 40),
                "revision": f"{revisions.get('play_music', '')}:{revisions.get('power', '')}",
            }
    return {"id": "", "text": "", "volume": 40, "revision": ""}
