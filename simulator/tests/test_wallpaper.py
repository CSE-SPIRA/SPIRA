import asyncio
import hashlib
from contextlib import suppress
from types import SimpleNamespace
from unittest.mock import AsyncMock

from fastapi.testclient import TestClient

from spira_simulator.api import create_app
from spira_simulator.wallpaper import Artwork, FRAMINGS, Wallpaper


TEXT = "  달빛 아래 설산\n"
EXPECTED = (
    "가장자리까지 꽉 찬 그림 한 장, 액자나 화면 테두리 없이. 16:9. 그림 안에 글자, "
    "숫자, 로고, 실제 캐릭터나 상표 없음(이름이 나오면 비슷한 느낌의 일반적인 모습으로). "
    "사람 없이 공간과 사물만 담은 배경. 부드럽고 따뜻한 색. 장면: "
)


class RateLimited(Exception):
    code = 429


def test_wallpaper_serial_queue_backoff_prompt_and_disk_cache(tmp_path):
    async def exercise():
        png = Artwork(b"wide", "image/png")
        jpeg = Artwork(b"detail", "image/jpeg")
        sleep = AsyncMock()
        generator = SimpleNamespace(generate=AsyncMock(side_effect=[RateLimited, png, jpeg, png, jpeg]))
        service = Wallpaper(tmp_path, generator, sleep=sleep)
        service.submit(TEXT)
        service.submit(TEXT)
        service.submit(TEXT.strip())
        assert not service.ready(TEXT)
        worker = asyncio.create_task(service.run())
        await service.queue.join()
        worker.cancel()
        with suppress(asyncio.CancelledError):
            await worker
        sleep.assert_awaited_once_with(30)
        first, second = (f"{EXPECTED}{TEXT}\n{framing}" for framing in FRAMINGS)
        assert [call.args[0] for call in generator.generate.await_args_list][:3] == [first, first, second]
        assert generator.generate.await_count == 5
        key = hashlib.sha256(TEXT.encode()).hexdigest()
        assert service.ready(TEXT) == [f"{key}/0.png", f"{key}/1.jpg"]
        assert service.file(f"{key}/1.jpg").read_bytes() == b"detail"
        assert service.file("../secret") is None
        cached = Wallpaper(tmp_path, generator)
        cached.submit(TEXT)
        assert cached.queue.empty()

    asyncio.run(exercise())


def test_wallpaper_retry_cap_and_timeout_leave_fallback(tmp_path):
    async def exercise():
        sleep = AsyncMock()
        generator = SimpleNamespace(generate=AsyncMock(side_effect=RateLimited))
        service = Wallpaper(tmp_path, generator, sleep=sleep)
        service.submit(TEXT)
        worker = asyncio.create_task(service.run())
        await service.queue.join()
        assert generator.generate.await_count == 6
        assert sleep.await_count == 5
        assert not service.ready(TEXT)
        service.submit(TEXT)
        assert service.queue.empty()
        worker.cancel()
        with suppress(asyncio.CancelledError):
            await worker

        async def hung(_prompt):
            await asyncio.Future()

        service = Wallpaper(tmp_path, SimpleNamespace(generate=hung), timeout=.01)
        service.submit(TEXT)
        worker = asyncio.create_task(service.run())
        await asyncio.wait_for(service.queue.join(), 1)
        assert not service.ready(TEXT)
        worker.cancel()
        with suppress(asyncio.CancelledError):
            await worker

    asyncio.run(exercise())


def test_unconfigured_viewer_uses_template(tmp_path, monkeypatch):
    monkeypatch.delenv("GOOGLE_APPLICATION_CREDENTIALS", raising=False)
    assert Wallpaper.from_env(tmp_path) is None
    with TestClient(create_app(tmp_path / "world.db", broker_enabled=False)) as client:
        assert "data-wallpaper-images" not in client.get("/sim/viewer").text
        assert client.get(f"/sim/assets/house/wallpaper-{Wallpaper.key(TEXT)}-0.png").status_code == 404


def test_prefetch_before_execution_and_serve_only_observed_artwork(tmp_path, monkeypatch):
    import json
    from pathlib import Path

    from spira_simulator.profile import Profile, load_profile, DEFAULT_PROFILE

    fixture = Path(__file__).resolve().parents[2] / "contracts/fixtures/ep_9031/plan.v3.json"
    plan = json.loads(fixture.read_text())
    action = next(action for task in plan["tasks"] for action in task["actions"] if action["cmd"] == "play_mood")
    action.update(cmd="ai_wallpaper", value=TEXT)
    source = SimpleNamespace(fetch=AsyncMock(return_value=plan))
    db = tmp_path / "world.db"
    profile = load_profile(DEFAULT_PROFILE).model_dump(by_alias=True)
    screen = next(device for device in profile["devices"] if device["device_type"] == "display")
    screen["properties"]["ai_wallpaper"] = {"initial": "", "schema": {"type": "string"}}
    generator = SimpleNamespace(
        generate=AsyncMock(return_value=Artwork(b"slide", "image/png")), close=AsyncMock(),
    )
    service = Wallpaper(db.with_suffix(".db.media") / "tv-artwork", generator)
    monkeypatch.setattr(Wallpaper, "from_env", lambda _directory: service)

    app = create_app(db, profile=Profile.model_validate(profile), broker_enabled=False, plan_source=source)
    with TestClient(app) as client:
        client.get("/sim/overlay").raise_for_status()
        client.portal.call(service.queue.join)
        assert generator.generate.await_count == 2
        assert "data-wallpaper-images" not in client.get("/sim/viewer").text
        app.state.world.command("op_tv", screen["target"], {"ai_wallpaper": TEXT}, {})
        assert "data-wallpaper-images" in client.get("/sim/viewer?fragment=true").text
        assert client.get(f"/sim/assets/house/wallpaper-{service.key(TEXT)}-0.png").content == b"slide"
        app.state.world.command("op_off", screen["target"], {"play_mood": None}, {})
        assert "data-wallpaper-images" not in client.get("/sim/viewer").text
        app.state.world.command("op_other", screen["target"], {"ai_wallpaper": "다른 장면"}, {})
        client.portal.call(service.queue.join)
        assert generator.generate.await_count == 4


def test_vertex_request_uses_service_account_project_and_image_only(monkeypatch):
    import sys
    from types import ModuleType
    from unittest.mock import Mock

    from spira_simulator.wallpaper import VertexImages

    generate = AsyncMock(return_value=SimpleNamespace(parts=[SimpleNamespace(
        inline_data=SimpleNamespace(data=b"mock-image", mime_type="image/webp"),
    )]))
    sdk = SimpleNamespace(models=SimpleNamespace(generate_content=generate), aclose=AsyncMock())
    genai = SimpleNamespace(
        Client=Mock(return_value=SimpleNamespace(aio=sdk)),
        types=SimpleNamespace(
            HttpOptions=dict, HttpRetryOptions=dict, GenerateContentConfig=dict, ImageConfig=dict,
        ),
    )
    credentials = SimpleNamespace(project_id="mock-project")
    load_credentials = Mock(return_value=credentials)
    google = ModuleType("google")
    google.genai = genai
    oauth2 = ModuleType("google.oauth2")
    oauth2.service_account = SimpleNamespace(Credentials=SimpleNamespace(
        from_service_account_file=load_credentials,
    ))
    monkeypatch.setitem(sys.modules, "google", google)
    monkeypatch.setitem(sys.modules, "google.genai", genai)
    monkeypatch.setitem(sys.modules, "google.oauth2", oauth2)
    monkeypatch.setenv("GOOGLE_APPLICATION_CREDENTIALS", "mock-credentials.json")
    monkeypatch.delenv("SPIRA_TV_IMAGE_MODEL", raising=False)

    async def exercise():
        service = Wallpaper.from_env(None)
        assert isinstance(service.generator, VertexImages)
        assert await service.generator.generate("image prompt") == Artwork(b"mock-image", "image/webp")
        await service.generator.close()

    asyncio.run(exercise())
    assert load_credentials.call_args.args == ("mock-credentials.json",)
    genai.Client.assert_called_once_with(
        vertexai=True, project="mock-project", location="global", credentials=credentials,
        http_options={"retry_options": {"attempts": 1}},
    )
    generate.assert_awaited_once_with(
        model="gemini-3.1-flash-lite-image", contents="image prompt",
        config={"response_modalities": ["IMAGE"], "image_config": {"aspect_ratio": "16:9"}},
    )
    sdk.aclose.assert_awaited_once()
    monkeypatch.setenv("SPIRA_TV_IMAGE_MODEL", "")
    assert Wallpaper.from_env(None) is None
