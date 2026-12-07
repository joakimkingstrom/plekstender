"""What a station plays from, for the player's DJ (which picks from it, in the player): the
tracks of its source (the whole library, the tracks you've forgotten, those you haven't heard
for ten years, one of your playlists; an artist's, an album's or a track's station plays from
the whole library, starting there), one version of each, without what it leaves out (artists,
and the albums and artists carrying a left-out genre, style or mood)."""

from __future__ import annotations

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from plekstender.api.schemas import StationSpec
from plekstender.db.models import Playlist, UserServer
from plekstender.playlists.builder import matching_songs
from plekstender.playlists.definition import Definition


async def _definition(db: AsyncSession, us: UserServer, spec: StationSpec) -> Definition | None:
    src = spec.source
    if src.kind in ("library", "artist", "album", "song"):
        return Definition(whole_library=True)
    if src.kind == "rediscover":
        return Definition(forgotten=True)
    if src.kind == "unheard":
        return Definition(long_unheard=True)
    playlist = await db.scalar(
        select(Playlist).where(Playlist.id == src.ref, Playlist.user_server_id == us.id)
    )
    return Definition.model_validate(playlist.definition) if playlist is not None else None


async def _left_out(
    db: AsyncSession, us: UserServer, spec: StationSpec
) -> tuple[set[int], set[int]]:
    """Artists left out, and the albums and artists carrying a left-out genre, style or mood."""
    artists = {x.key for x in spec.left_out if x.kind == "artist"}
    tags = [x.key for x in spec.left_out if x.kind != "artist"]
    tagged: set[int] = set()
    if tags:
        rows = await db.execute(
            text(
                "SELECT rating_key FROM item_tags WHERE server_id = :server AND tag_id = ANY(:tags)"
            ),
            {"server": us.server_id, "tags": tags},
        )
        tagged = {int(r[0]) for r in rows.all()}
    return artists, tagged


async def source_keys(
    db: AsyncSession, us: UserServer, user_id: int, spec: StationSpec
) -> list[int]:
    """The station's tracks to pick from (see the module's notes)."""
    d = await _definition(db, us, spec)
    if d is None:
        return []
    songs = await matching_songs(
        db, user_id=user_id, server_id=us.server_id, sections=us.music_section_keys, d=d
    )
    artists, tagged = await _left_out(db, us, spec)
    return [
        s.rating_key
        for s in songs
        if s.artist_key not in artists
        and s.artist_key not in tagged
        and (s.album_key is None or s.album_key not in tagged)
    ]
