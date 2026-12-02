"""Generate and cache TV artwork independently of device read-back."""

import asyncio
import hashlib
import logging
import os
import re
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import NamedTuple

log = logging.getLogger(__name__)
PROMPT = (
    "가장자리까지 꽉 찬 그림 한 장, 액자나 화면 테두리 없이. 16:9. 그림 안에 글자, "
    "숫자, 로고, 실제 캐릭터나 상표 없음(이름이 나오면 비슷한 느낌의 일반적인 모습으로). "
    "사람 없이 공간과 사물만 담은 배경. 부드럽고 따뜻한 색. 장면: {text}"
)
FRAMINGS = ("장면 전체를 넓게 담은 구도.", "장면의 일부를 가까이 담은 구도.")
IMAGE_TYPES = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp"}
IMAGE_NAME = re.compile(r"[0-9a-f]{64}/[01]\.(?:png|jpg|webp)")


class Artwork(NamedTuple):
    data: bytes
    mime: str


class VertexImages:
    def __init__(self, model: str, credentials_path: str):
        self.model = model
        self.credentials_path = credentials_path
        self.client = None

    async def generate(self, prompt: str) -> Artwork:
        from google import genai
        from google.genai import types
        from google.oauth2 import service_account

        if self.client is None:
            credentials = service_account.Credentials.from_service_account_file(
                self.credentials_path, scopes=["https://www.googleapis.com/auth/cloud-platform"],
            )
            self.client = genai.Client(
                vertexai=True, project=credentials.project_id, location="global",
                credentials=credentials,
                http_options=types.HttpOptions(
                    retry_options=types.HttpRetryOptions(attempts=1),
                ),
            ).aio
        response = await self.client.models.generate_content(
            model=self.model,
            contents=prompt,
            config=types.GenerateContentConfig(
                response_modalities=["IMAGE"], image_config=types.ImageConfig(aspect_ratio="16:9"),
            ),
        )
        for part in response.parts or ():
            image = part.inline_data
            if image and image.data and image.mime_type in IMAGE_TYPES:
                return Artwork(image.data, image.mime_type)
        raise ValueError("Vertex returned no supported image")

    async def close(self):
        if self.client is not None:
            await self.client.aclose()


class Wallpaper:
    def __init__(self, directory: Path, generator, *, sleep=asyncio.sleep, timeout=90):
        self.directory = directory
        self.generator = generator
        self.sleep = sleep
        self.timeout = timeout
        self.queue: asyncio.Queue[tuple[str, str]] = asyncio.Queue()
        self.requested: set[str] = set()

    @classmethod
    def from_env(cls, directory: Path):
        model = os.getenv("SPIRA_TV_IMAGE_MODEL", "gemini-3.1-flash-lite-image").strip()
        credentials = os.getenv("GOOGLE_APPLICATION_CREDENTIALS")
        if model and credentials:
            return cls(directory, VertexImages(model, credentials))

    @staticmethod
    def key(text: str) -> str:
        return hashlib.sha256(text.encode("utf-8")).hexdigest()

    def ready(self, text: str) -> list[str]:
        folder = self.directory / self.key(text)
        files = []
        for index in range(len(FRAMINGS)):
            match = next((folder / f"{index}{ext}" for ext in IMAGE_TYPES.values()
                          if (folder / f"{index}{ext}").is_file()), None)
            if match is None:
                return []
            files.append(f"{folder.name}/{match.name}")
        return files

    def submit(self, text: str):
        if not text.strip():
            return
        key = self.key(text)
        if key not in self.requested and not self.ready(text):
            self.requested.add(key)
            self.queue.put_nowait((key, text))

    def file(self, name: str) -> Path | None:
        if IMAGE_NAME.fullmatch(name):
            path = self.directory / name
            if path.is_file():
                return path

    async def _generate(self, text: str):
        images = []
        retries = 0
        for framing in FRAMINGS:
            prompt = f"{PROMPT.format(text=text)}\n{framing}"
            while True:
                try:
                    images.append(await self.generator.generate(prompt))
                    break
                except Exception as error:
                    if getattr(error, "code", None) != 429 or retries == 5:
                        raise
                    retries += 1
                    await self.sleep(30)
        return images

    async def run(self):
        while True:
            key, text = await self.queue.get()
            try:
                async with asyncio.timeout(self.timeout):
                    images = await self._generate(text)
                self.directory.mkdir(parents=True, exist_ok=True)
                # A directory rename publishes the finished slides together.
                with TemporaryDirectory(dir=self.directory) as temporary:
                    stage = Path(temporary)
                    for index, (data, mime) in enumerate(images):
                        (stage / f"{index}{IMAGE_TYPES[mime]}").write_bytes(data)
                    stage.rename(self.directory / key)
            except Exception:
                log.warning("TV wallpaper generation failed")
            finally:
                self.queue.task_done()
