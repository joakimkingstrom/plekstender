"""Transcoding for shared links: a track under the admin's cap (CD quality, or AAC at a
bitrate), for the people a link is shared with, who can't reach the Plex server.

The player doesn't come here: it plays straight from Plex, which converts for it. The whole
track is converted once by ffmpeg, read straight from Plex as previews are (so the token never
reaches a command line), and kept under DATA_DIR/transcodes: it's served from there in byte
ranges like any file, so seeking works as it does for the file itself. The server picks the
target from the file's average bitrate (`capped`).
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import os
from pathlib import Path
from typing import Literal, get_args

from plekstender import disk_cache, shared
from plekstender.config import Settings
from plekstender.db.models import Track
from plekstender.plex.server import PlexServerClient
from plekstender.previews import Command, PreviewError, _run_downloaded, _run_piped, ffmpeg_exe

log = logging.getLogger(__name__)

# What a shared link's track can be sent as, under the admin's cap: CD quality (FLAC 16-bit at
# 44.1 kHz) or AAC at a bitrate. (The player plays from Plex, which converts for it.)
Target = Literal["cd44", "aac320", "aac256", "aac192", "aac128", "aac96"]
TARGETS: tuple[Target, ...] = get_args(Target)
# The cap an admin can choose for shared links: as the file is, CD quality, or a bitrate.
Quality = Literal["original", "cd", "320", "256", "192", "128", "96"]

TIMEOUT = 300  # (a 20-minute FLAC takes seconds; a slow Plex link is the worry)
MAX_CACHE_BYTES = 3 * 1024 * 1024 * 1024
CONCURRENCY = 2

_semaphore = asyncio.Semaphore(CONCURRENCY)
_locks: dict[Path, asyncio.Lock] = {}


class TranscodeError(Exception):
    """The track couldn't be converted (no file, Plex unreachable, unreadable audio)."""


def media_type(target: Target) -> str:
    return "audio/mp4" if target.startswith("aac") else "audio/flac"


def _suffix(target: Target) -> str:
    return ".m4a" if target.startswith("aac") else ".flac"


def transcodes_dir(settings: Settings) -> Path:
    return settings.data_dir / "transcodes"


def cached_path(settings: Settings, track: Track, target: Target) -> Path:
    # The part key changes when the file does (Plex puts its time in it).
    part = hashlib.sha256((track.part_key or "").encode()).hexdigest()[:10]
    name = f"{track.rating_key}-{part}-{target}{_suffix(target)}"
    return transcodes_dir(settings) / str(track.server_id) / name


def codec_args(target: Target) -> list[str]:
    """ffmpeg's output options for a target."""
    if target == "cd44":
        return ["-af", "aresample=44100:dither_method=triangular", "-c:a", "flac",
                "-sample_fmt", "s16", "-f", "flac"]  # fmt: skip
    kbps = target.removeprefix("aac")
    # (AAC goes up to 96 kHz, and music needs no more than 48: hi-res comes down to its family.)
    return ["-af", "aformat=sample_rates=44100|48000", "-c:a", "aac", "-b:a", f"{kbps}k",
            "-movflags", "+faststart", "-f", "mp4"]  # fmt: skip


def _command(target: Target) -> Command:
    def make(exe: str, source: str, out: Path) -> list[str]:
        return [exe, "-hide_banner", "-nostats", "-loglevel", "error", "-i", source,
                "-map", "0:a:0", "-vn", "-map_metadata", "-1", *codec_args(target),
                "-y", str(out)]  # fmt: skip

    return make


async def transcoded(
    settings: Settings, client: PlexServerClient, track: Track, target: Target
) -> Path:
    """The track converted to `target`: from the cache, or made now."""
    if not track.part_key:
        raise TranscodeError("This track has no file")
    path = cached_path(settings, track, target)
    async with _locks.setdefault(path, asyncio.Lock()):
        if await asyncio.to_thread(path.exists):
            await asyncio.to_thread(path.touch)  # (recently used: kept longest)
            return path
        await asyncio.to_thread(path.parent.mkdir, parents=True, exist_ok=True)
        # (Each process writes a file of its own until it's whole.)
        partial = path.with_name(f"{path.name}.{os.getpid()}.part")
        exe = ffmpeg_exe(settings)
        make = _command(target)
        try:
            # One process makes it (the same track asked for twice lands in two of them):
            # the others wait here, and find it made.
            async with _semaphore, shared.lock(f"file:{path}"):
                if await asyncio.to_thread(path.exists):
                    return path
                code, text = await _run_piped(exe, client, track.part_key, partial, make, TIMEOUT)
                if code != 0 or not partial.exists() or partial.stat().st_size == 0:
                    log.debug("piped transcode failed (%s), downloading: %s", code, text[-500:])
                    code, text = await _run_downloaded(
                        exe, client, track.part_key, partial, make, TIMEOUT
                    )
        except (PreviewError, OSError) as exc:
            partial.unlink(missing_ok=True)
            log.warning("transcoding %s to %s failed: %s", track.rating_key, target, exc)
            raise TranscodeError("This track couldn't be converted") from exc
        if code != 0 or not partial.exists() or partial.stat().st_size == 0:
            partial.unlink(missing_ok=True)
            log.warning("transcoding %s to %s failed: %s", track.rating_key, target, text[-800:])
            raise TranscodeError("This track couldn't be converted")
        partial.replace(path)
        return path


def capped(track: Track, cap: Quality) -> Target | None:
    """For a shared link: what a track is sent as under the admin's cap (None: as it is).
    Only the file's average bitrate is known here, so CD quality caps at its bitrate too."""
    if cap == "original":
        return None
    limit = 1411 if cap == "cd" else int(cap)
    if track.file_size and track.duration_ms:
        average = track.file_size * 8 / track.duration_ms  # kbps
        if average <= limit * 1.15:  # (within the cap, give or take a container's overhead)
            return None
    return "cd44" if cap == "cd" else f"aac{cap}"  # type: ignore[return-value]


def trim_cache(settings: Settings, max_bytes: int = MAX_CACHE_BYTES) -> int:
    """Remove the least recently used conversions beyond `max_bytes`. Returns files removed."""
    return disk_cache.trim(transcodes_dir(settings), max_bytes)
