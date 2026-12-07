"""The track table: what the player's DJs need to know of every track the person can see, sent
once and kept by the player (asked again now and then), so the DJs run in the player itself.

By column, not by row (each column a list, a track the same place in each), with artists'
names and albums' years in tables of their own: about a third of the size of rows, before the
gzip. What's known per track:

- where it is: its library (an index into `sections`), its artist and album;
- what it's called (its title, the title it's matched by across versions, and the artist it's
  credited to when that isn't the album's artist, and who that is, matched across albums: an
  index into `by`);
- how it leans: its popularity (Last.fm listeners), the person's rating, its energy (from its
  moods, styles and genres, and its album's and artist's: -1 calm ... 1 loud);
- what the person has heard: when last (Plex's last play, or a listen in their history),
  and how often.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from plekstender.db.models import Album, Artist, Track, UserServer
from plekstender.library.queries import plays_of, visible
from plekstender.playlists.energy import energies, song_energy

EPOCH = dt.datetime(1970, 1, 1, tzinfo=dt.UTC)


def _seconds(at: dt.datetime | None) -> int | None:
    if at is None:
        return None
    if at.tzinfo is None:
        at = at.replace(tzinfo=dt.UTC)
    return int((at - EPOCH).total_seconds())


async def track_table(db: AsyncSession, us: UserServer, user_id: int) -> dict[str, Any]:
    """Every track the person can see, by column (see the module's notes)."""
    state, cond, where = visible(Track, user_id, us)
    rows = (
        await db.execute(
            select(
                Track.rating_key,
                Track.section_key,
                Track.artist_rating_key,
                Track.album_rating_key,
                Track.title,
                Track.title_norm,
                Track.original_title,
                Track.artist_key,
                Track.popularity,
                state.user_rating,
                state.last_viewed_at,
                state.last_listened_at,
                plays_of(state),
            )
            .join(state, cond)
            .where(*where)
            .order_by(Track.rating_key)
        )
    ).all()
    albums = {r.album_rating_key for r in rows if r.album_rating_key is not None}
    artists = {r.artist_rating_key for r in rows if r.artist_rating_key is not None}
    found = await energies(db, us.server_id, [r.rating_key for r in rows] + [*albums, *artists])
    years: dict[int, int | None] = {}
    if albums:
        years = dict(
            (
                await db.execute(
                    select(Album.rating_key, Album.year).where(
                        Album.server_id == us.server_id, Album.rating_key.in_(albums)
                    )
                )
            )
            .tuples()
            .all()
        )
    names: dict[int, str] = {}
    if artists:
        names = dict(
            (
                await db.execute(
                    select(Artist.rating_key, Artist.title).where(
                        Artist.server_id == us.server_id, Artist.rating_key.in_(artists)
                    )
                )
            )
            .tuples()
            .all()
        )
    sections = sorted({r.section_key for r in rows})
    where_is = {s: i for i, s in enumerate(sections)}
    by = sorted({r.artist_key for r in rows if r.artist_key})
    by_is = {a: i for i, a in enumerate(by)}

    def energy(r: Any) -> float | None:
        e = song_energy(
            found.get(r.rating_key),
            found.get(r.album_rating_key) if r.album_rating_key is not None else None,
            found.get(r.artist_rating_key) if r.artist_rating_key is not None else None,
        )
        return round(e, 3) if e is not None else None

    def heard(r: Any) -> int | None:
        times = [t for t in (r.last_viewed_at, r.last_listened_at) if t is not None]
        return _seconds(max(times, key=lambda t: _seconds(t) or 0)) if times else None

    album_keys = sorted(albums)
    artist_keys = sorted(artists)
    return {
        "sections": sections,
        "by": by,
        "artists": {"key": artist_keys, "name": [names.get(k) for k in artist_keys]},
        "albums": {"key": album_keys, "year": [years.get(k) for k in album_keys]},
        "tracks": {
            "key": [r.rating_key for r in rows],
            "section": [where_is[r.section_key] for r in rows],
            "artist": [r.artist_rating_key for r in rows],
            "album": [r.album_rating_key for r in rows],
            "title": [r.title for r in rows],
            "title_norm": [r.title_norm for r in rows],
            "credit": [r.original_title for r in rows],
            "by": [by_is[r.artist_key] if r.artist_key else None for r in rows],
            "popularity": [r.popularity or 0 for r in rows],
            "rating": [r.user_rating for r in rows],
            "energy": [energy(r) for r in rows],
            "heard": [heard(r) for r in rows],
            "plays": [int(r[-1] or 0) for r in rows],
        },
    }


def version_of(table: dict[str, Any]) -> str:
    """The table's version (its contents' hash): the player asks again with it, and gets the
    table only when it's changed."""
    return hashlib.sha256(json.dumps(table, separators=(",", ":")).encode()).hexdigest()[:20]
