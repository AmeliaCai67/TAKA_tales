"""Render the three TAKA voice preview clips from the shared registry.

Offline only: reads packages/story-schema/taka-voices.json, calls
tts_pipeline.provider.synthesize() with the Chinese config, and writes
apps/player/public/assets/taka-voices/<id>.mp3 atomically.

Run:
  DASHSCOPE_API_KEY=... packages/tts-pipeline/.venv/bin/python scripts/render_taka_voice_previews.py
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REGISTRY = ROOT / "packages" / "story-schema" / "taka-voices.json"
OUT_DIR = ROOT / "apps" / "player" / "public" / "assets" / "taka-voices"
MIN_MP3_BYTES = 2048
RETRIES = 3

sys.path.insert(0, str(ROOT / "packages" / "tts-pipeline"))

from tts_pipeline import provider  # noqa: E402


def load_voices() -> list[dict]:
    data = json.loads(REGISTRY.read_text(encoding="utf-8"))
    voices = data.get("voices")
    if not isinstance(voices, list) or not voices:
        raise RuntimeError(f"No voices in {REGISTRY}")
    for option in voices:
        for field in ("id", "previewText", "cosyvoice_voice_id", "rate", "pitch"):
            if option.get(field) in (None, ""):
                raise RuntimeError(f"Voice {option.get('id')!r} missing {field}")
    return voices


def config_for(option: dict) -> dict:
    # Same keys the backend builds in apps/api/app/taka_voices.py.
    return {
        "provider": "aliyun",
        "voice": option["cosyvoice_voice_id"],
        "rate": option["rate"],
        "pitch": option["pitch"],
    }


def validate_mp3(audio: bytes, label: str) -> None:
    if len(audio) < MIN_MP3_BYTES:
        raise RuntimeError(f"{label}: audio too small ({len(audio)} bytes)")
    if not (audio.startswith(b"ID3") or (audio[0] == 0xFF and audio[1] & 0xE0 == 0xE0)):
        raise RuntimeError(f"{label}: not an MP3 stream")


async def render(option: dict) -> Path:
    target = OUT_DIR / f"{option['id']}.mp3"
    part = target.with_suffix(".part.mp3")
    cfg = config_for(option)
    try:
        last_error: Exception | None = None
        for attempt in range(RETRIES):
            try:
                audio = await provider.synthesize(option["previewText"], cfg)
                validate_mp3(audio, option["id"])
                part.write_bytes(audio)
                part.replace(target)
                return target
            except Exception as exc:  # noqa: BLE001 - retry provider/network failures
                last_error = exc
                if attempt < RETRIES - 1:
                    await asyncio.sleep(1.5 * (attempt + 1))
        raise RuntimeError(f"{option['id']}: render failed after {RETRIES} attempts: {last_error}")
    finally:
        part.unlink(missing_ok=True)


async def main() -> int:
    if not os.environ.get("DASHSCOPE_API_KEY", "").strip():
        print("DASHSCOPE_API_KEY is not configured", file=sys.stderr)
        return 2
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for option in load_voices():
        path = await render(option)
        print(f"{option['id']}: {path.stat().st_size} bytes -> {path.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
