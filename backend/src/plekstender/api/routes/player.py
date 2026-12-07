"""The player (Play mode): songs streamed through Plekstender, and play queues kept by Plex.

The browser never gets the Plex token: files come through here, with byte ranges for seeking.
Each browser is a player of its own to Plex (`player`, an id the browser makes and keeps),
so Plex shows it in Now Playing and counts its plays as it does Plexamp's.
"""

from __future__ import annotations

import asyncio
import datetime as dt
import json
import logging
import re
from collections import Counter
from pathlib import Path, PurePosixPath
from typing import Annotated, Any

import httpx
from fastapi import APIRouter, Header, HTTPException, Query, Response, status
from fastapi.responses import StreamingResponse
from sqlalchemy import and_, func, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.background import BackgroundTask

from plekstender.api.deps import (
    CipherDep,
    DbDep,
    HttpDep,
    PlexTvDep,
    SettingsDep,
    UserDep,
)
from plekstender.api.routes.library.base import IMAGE_PATH
from plekstender.api.routes.library.parts import _cover_of, _originals
from plekstender.api.routes.previews import visible_track
from plekstender.api.routes.servers import get_user_server, server_client, user_plex_token
from plekstender.api.schemas import (
    MIX_PATH,
    STATION_PATH,
    AlbumNeighbourOut,
    DirectConnection,
    HubItemOut,
    HubOut,
    LyricLineOut,
    LyricsOut,
    LyricWordOut,
    PlexDirectOut,
    PlexMixOut,
    QueueAlbumExtra,
    QueueExtrasOut,
    QueueTrackExtra,
    StationOut,
    TrackTableOut,
)
from plekstender.config import Settings
from plekstender.cover_songs import settled
from plekstender.db.models import (
    Album,
    AlbumColour,
    Artist,
    Listen,
    MediaFile,
    PlexServer,
    SongCover,
    Track,
    UserServer,
)
from plekstender.library.queries import visible
from plekstender.player import transcode
from plekstender.player.lyrics import Kind as LyricsKind
from plekstender.player.lyrics import Line as LyricLine
from plekstender.player.lyrics import from_files as lyrics_from_files
from plekstender.player.track_table import track_table, version_of
from plekstender.plex.server import PlexServerClient
from plekstender.plex.tv import PlexError
from plekstender.security.crypto import TokenCipher

router = APIRouter(prefix="/api/servers/{server_id}/player", tags=["player"])

RECENT_DAYS = 90  # how far back Play home's Recently played looks
log = logging.getLogger(__name__)

RANGE = re.compile(r"^bytes=\d*-\d*$")
AUDIO_TYPES = {
    "flac": "audio/flac",
    "mp3": "audio/mpeg",
    "m4a": "audio/mp4",
    "mp4": "audio/mp4",
    "aac": "audio/aac",
    "ogg": "audio/ogg",
    "oga": "audio/ogg",
    "opus": "audio/ogg",
    "wav": "audio/wav",
    "aif": "audio/aiff",
    "aiff": "audio/aiff",
}


async def _client(
    db: DbDep,
    user: UserDep,
    server_id: int,
    settings: SettingsDep,
    http: HttpDep,
    cipher: TokenCipher,
) -> tuple[UserServer, PlexServerClient]:
    us = await get_user_server(db, user, server_id)
    return us, server_client(us, cipher, settings, http)


def _plex_failed(exc: PlexError) -> HTTPException:
    if exc.status == 404:
        return HTTPException(status.HTTP_404_NOT_FOUND, "Not on the server")
    return HTTPException(status.HTTP_502_BAD_GATEWAY, "Plex couldn't do that")


async def _extras(
    db: AsyncSession, us: UserServer, rating_keys: set[int], albums: set[int]
) -> QueueExtrasOut:
    """The albums' years and their covers' main colours where worked out (for the app's colours
    from what's playing), and whose song each track is when it's a cover."""
    out_albums: list[QueueAlbumExtra] = []
    if albums:
        rows = await db.execute(
            select(Album.rating_key, Album.year, AlbumColour.hex)
            .outerjoin(
                AlbumColour,
                and_(
                    AlbumColour.server_id == Album.server_id,
                    AlbumColour.rating_key == Album.rating_key,
                ),
            )
            .where(Album.server_id == us.server_id, Album.rating_key.in_(albums))
        )
        out_albums = [
            QueueAlbumExtra(rating_key=key, colour=hex_ or None, year=year or None)
            for key, year, hex_ in rows.all()
            if hex_ or year
        ]
    covers: list[QueueTrackExtra] = []
    if rating_keys:
        found = await db.execute(
            select(Track.rating_key, SongCover)
            .join(
                SongCover,
                and_(
                    SongCover.artist_key == Track.artist_key,
                    SongCover.title_norm == Track.title_norm,
                ),
            )
            .where(
                Track.server_id == us.server_id,
                Track.rating_key.in_(rating_keys),
                SongCover.status == "cover",
                settled(),  # (not those whose song isn't known yet)
            )
        )
        cover_rows = found.all()
        # (Where the original is in the library, as album pages have it: Now playing links there.)
        originals = await _originals(
            db,
            us.user_id,
            us,
            {(c.original_artist, c.original_title) for _, c in cover_rows if c.original_artist},
        )
        covers = [
            QueueTrackExtra(
                rating_key=key,
                cover_of=_cover_of(
                    c,
                    originals.get((c.original_artist, c.original_title))
                    if c.original_artist
                    else None,
                ),
            )
            for key, c in cover_rows
        ]
    return QueueExtrasOut(albums=out_albums, covers=covers)


# --- straight from Plex -----------------------------------------------------------------


@router.get("/track-table", response_model=TrackTableOut)
async def get_track_table(
    server_id: int,
    db: DbDep,
    user: UserDep,
    if_none_match: Annotated[str | None, Header()] = None,
) -> Response:
    """Every track the person can see, by column, for the player's DJs (kept by the player,
    asked again now and then: 304 when it hasn't changed)."""
    us = await get_user_server(db, user, server_id)
    table = await track_table(db, us, user.id)
    version = version_of(table)
    headers = {"ETag": f'"{version}"', "Cache-Control": "private, no-cache"}
    if if_none_match and if_none_match.strip('W/"') == version:
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
    body = json.dumps({"version": version, **table}, separators=(",", ":"))
    return Response(body, media_type="application/json", headers=headers)


@router.post("/direct", response_model=PlexDirectOut)
async def direct(
    server_id: int,
    response: Response,
    db: DbDep,
    user: UserDep,
    settings: SettingsDep,
    http: HttpDep,
    cipher: CipherDep,
    plex: PlexTvDep,
) -> PlexDirectOut:
    """To play straight from Plex: the Plex server's addresses, as plex.tv lists them for the
    person (on its own network first; its relay left out, as too slow for music), then the one
    Plekstender uses, and a short-lived token for that server only (Plex's own, made now)."""
    response.headers["Cache-Control"] = "no-store"
    us, client = await _client(db, user, server_id, settings, http, cipher)
    found: list[DirectConnection] = []
    try:
        for r in await plex.get_servers(user_plex_token(user, cipher)):
            if r.client_identifier == us.server.machine_identifier:
                found = [
                    DirectConnection(uri=c.uri, local=c.local)
                    for c in sorted(r.connections, key=lambda c: not c.local)
                    if not c.relay
                ]
    except (httpx.HTTPError, PlexError) as exc:
        log.info("Straight from Plex: plex.tv's addresses: %s", exc)
    if us.connection_uri.rstrip("/") not in {c.uri.rstrip("/") for c in found}:
        found.append(DirectConnection(uri=us.connection_uri, local=us.connection_kind == "local"))
    try:
        token = await client.delegation_token()
    except (httpx.HTTPError, PlexError) as exc:
        log.info("Straight from Plex: no short-lived token: %s", exc)
        token = None
    return PlexDirectOut(
        connections=found,
        token=token,
        client=settings.plex_client_identifier,
        machine=us.server.machine_identifier,
    )


# --- streams (shared links, a mix tape tried out; the player and casting play from Plex) ---


async def stream_converted(
    settings: Settings,
    client: PlexServerClient,
    track: Track,
    target: transcode.Target,
    byte_range: str | None,
) -> StreamingResponse:
    """A track converted to `target` (made the first time, then from the cache), in ranges."""
    if byte_range and not RANGE.match(byte_range):
        raise HTTPException(status.HTTP_416_RANGE_NOT_SATISFIABLE, "Bad range")
    try:
        path = await transcode.transcoded(settings, client, track, target)
    except transcode.TranscodeError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(exc)) from exc
    return await serve_file(path, transcode.media_type(target), byte_range)


async def serve_file(path: Path, media_type: str, byte_range: str | None) -> StreamingResponse:
    """A file on disk in byte ranges (one range: what audio elements ask for)."""
    size = (await asyncio.to_thread(path.stat)).st_size
    start, end, code = 0, size - 1, status.HTTP_200_OK
    if byte_range:
        first, _, last = byte_range.removeprefix("bytes=").partition("-")
        if first:
            start, end = int(first), min(int(last), size - 1) if last else size - 1
        elif last:  # (the last N bytes)
            start = max(0, size - int(last))
        if start >= size or start > end:
            raise HTTPException(
                status.HTTP_416_RANGE_NOT_SATISFIABLE,
                "Bad range",
                headers={"Content-Range": f"bytes */{size}"},
            )
        code = status.HTTP_206_PARTIAL_CONTENT
    length = end - start + 1

    async def body() -> Any:
        left = length
        with path.open("rb") as file:
            await asyncio.to_thread(file.seek, start)
            while left > 0:
                chunk = await asyncio.to_thread(file.read, min(64 * 1024, left))
                if not chunk:
                    break
                left -= len(chunk)
                yield chunk

    headers = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, no-transform",
        "Content-Length": str(length),
    }
    if code == status.HTTP_206_PARTIAL_CONTENT:
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
    return StreamingResponse(body(), status_code=code, headers=headers, media_type=media_type)


async def stream_file(
    client: PlexServerClient, track: Track, byte_range: str | None, player: str | None
) -> StreamingResponse:
    """A song's file as it is, from Plex, with byte ranges for seeking."""
    rating_key = track.rating_key
    if not track.part_key:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This track has no file")
    if byte_range and not RANGE.match(byte_range):
        raise HTTPException(status.HTTP_416_RANGE_NOT_SATISFIABLE, "Bad range")
    # Opened twice if need be: a connection Plex has closed while it was kept for reuse fails
    # the first request on it at once (the songs skipped "at random"); a fresh one works.
    for attempt in (1, 2):
        try:
            cm = client.stream_part(track.part_key, byte_range=byte_range, player=player)
        except PlexError as exc:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "This track has no file") from exc
        try:
            resp: httpx.Response = await cm.__aenter__()
            break
        except httpx.HTTPError as exc:
            log.warning("Streaming song %s: %s (try %s)", rating_key, type(exc).__name__, attempt)
            if attempt == 2:
                raise HTTPException(
                    status.HTTP_502_BAD_GATEWAY, "Plex couldn't be reached"
                ) from exc

    closed = False

    async def close() -> None:
        nonlocal closed
        if not closed:
            closed = True
            await cm.__aexit__(None, None, None)

    if resp.status_code not in (200, 206):
        log.warning("Streaming song %s: Plex answered %s", rating_key, resp.status_code)
        await close()
        if resp.status_code == 416:
            raise HTTPException(status.HTTP_416_RANGE_NOT_SATISFIABLE, "Bad range")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, f"Plex returned HTTP {resp.status_code}")

    async def body() -> Any:
        try:
            async for chunk in resp.aiter_raw(64 * 1024):
                yield chunk
        finally:
            await close()

    headers = {"Accept-Ranges": "bytes", "Cache-Control": "private, no-transform"}
    for name in ("content-length", "content-range"):
        if name in resp.headers:
            headers[name] = resp.headers[name]
    suffix = PurePosixPath(track.part_key).suffix.lstrip(".").lower()
    media_type = AUDIO_TYPES.get(suffix) or resp.headers.get("content-type", "audio/mpeg")
    return StreamingResponse(
        body(),
        status_code=resp.status_code,
        headers=headers,
        media_type=media_type,
        background=BackgroundTask(close),  # (also when the browser goes before it starts)
    )


# --- stations -----------------------------------------------------------------------------


@router.get("/stations", response_model=list[StationOut])
async def stations(
    server_id: int,
    db: DbDep,
    user: UserDep,
    settings: SettingsDep,
    http: HttpDep,
    cipher: CipherDep,
) -> list[StationOut]:
    """The radio stations Plex offers for the user's music libraries (those that play as they
    are; Genre, Style, Mood and Decade radio need a choice first, and come later)."""
    us, client = await _client(db, user, server_id, settings, http, cipher)
    out: list[StationOut] = []
    seen: set[str] = set()
    for section in us.music_section_keys:
        try:
            found = await client.stations(section)
        except PlexError:
            continue
        for item in found:
            key = str(item.get("key", ""))
            if item.get("type") == "directory" or not re.match(STATION_PATH, key) or key in seen:
                continue
            seen.add(key)
            out.append(
                StationOut(
                    title=str(item.get("title") or "Radio"), station=key, thumb=item.get("thumb")
                )
            )
    return out


@router.get("/mixes", response_model=list[PlexMixOut])
async def plex_mixes(
    server_id: int,
    db: DbDep,
    user: UserDep,
    settings: SettingsDep,
    http: HttpDep,
    cipher: CipherDep,
) -> list[PlexMixOut]:
    """Plex's own mixes for the user's music libraries ("Mixes for you", as in Plexamp)."""
    us, client = await _client(db, user, server_id, settings, http, cipher)
    out: list[PlexMixOut] = []
    seen: set[str] = set()
    for section in us.music_section_keys:
        try:
            found = await client.mixes(section)
        except PlexError:
            continue
        for m in found:
            key = str(m.get("key") or "")
            if key in seen or not re.match(MIX_PATH, key) or ".." in key:
                continue
            seen.add(key)
            thumb = m.get("composite") or m.get("thumb")
            if thumb and not IMAGE_PATH.match(str(thumb)):
                # (Logged, so a new form of Plex's mix pictures can be allowed in IMAGE_PATH.)
                log.info("A Plex mix's picture isn't one the image proxy serves: %s", thumb)
                thumb = None
            out.append(
                PlexMixOut(
                    title=str(m.get("title") or "A mix"),
                    key=key,
                    subtitle=m.get("summary") or m.get("subtitle") or None,
                    thumb=thumb,
                )
            )
    # Its picture: the artist it's built on (Plex's own mix pictures don't always come
    # through): the one it's named after ("Paramore Mix"), else the one most of its first
    # tracks are by. Without one with a picture, the covers of its first few albums.
    artists = {
        title.lower(): (key, thumb)
        for key, title, thumb in (
            await db.execute(
                select(Artist.rating_key, Artist.title, Artist.thumb).where(
                    Artist.server_id == us.server_id,
                    Artist.section_key.in_(us.music_section_keys),
                    Artist.thumb.is_not(None),
                )
            )
        ).all()
    }
    named = {
        mix.key: artists[base.lower()][1]
        for mix in out
        if (base := re.sub(r"\s+(mix|radio)$", "", mix.title, flags=re.I)).lower() in artists
    }
    for mix in out:
        if mix.key in named:
            mix.thumb = named[mix.key]
    bare = [mix for mix in out if mix.key not in named]
    listed = await asyncio.gather(
        *(client.items_of(mix.key) for mix in bare), return_exceptions=True
    )
    tracks = {
        mix.key: [
            int(i["ratingKey"]) for i in items if i.get("type") == "track" and i.get("ratingKey")
        ][:60]
        for mix, items in zip(bare, listed, strict=True)
        if isinstance(items, list)
    }
    wanted = {k for keys in tracks.values() for k in keys}
    album_of: dict[int, tuple[int, str]] = {}
    artist_of: dict[int, str] = {}
    if wanted:
        rows = await db.execute(
            select(Track.rating_key, Album.rating_key, Album.thumb, Artist.thumb)
            .join(Album, Album.rating_key == Track.album_rating_key)
            .outerjoin(
                Artist,
                (Artist.server_id == Track.server_id)
                & (Artist.rating_key == Track.artist_rating_key),
            )
            .where(
                Track.server_id == us.server_id,
                Album.server_id == us.server_id,
                Track.rating_key.in_(wanted),
            )
        )
        for track, album, cover, picture in rows.all():
            if cover:
                album_of[track] = (album, cover)
            if picture:
                artist_of[track] = picture
    for mix in bare:
        keys = tracks.get(mix.key, [])
        most = Counter(artist_of[k] for k in keys[:20] if k in artist_of).most_common(1)
        if most:
            mix.thumb = most[0][0]
            continue
        albums: dict[int, str] = {}
        for k in keys:
            if k in album_of and len(albums) < 4:
                albums.setdefault(*album_of[k])
        mix.covers = list(albums.values())
        mix.thumb = None if mix.covers else mix.thumb
    return out


@router.get("/mixes/tracks", response_model=list[int])
async def plex_mix_tracks(
    server_id: int,
    db: DbDep,
    user: UserDep,
    settings: SettingsDep,
    http: HttpDep,
    cipher: CipherDep,
    key: Annotated[str, Query(pattern=MIX_PATH, max_length=500)],
) -> list[int]:
    """A Plex mix's tracks, in order (to keep it as a playlist)."""
    if ".." in key:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Not a mix")
    _, client = await _client(db, user, server_id, settings, http, cipher)
    try:
        items = await client.items_of(key)
    except PlexError as exc:
        raise _plex_failed(exc) from exc
    return [int(i["ratingKey"]) for i in items if i.get("type") == "track" and i.get("ratingKey")]


@router.get("/hubs", response_model=list[HubOut])
async def hubs(
    server_id: int,
    db: DbDep,
    user: UserDep,
    settings: SettingsDep,
    http: HttpDep,
    cipher: CipherDep,
) -> list[HubOut]:
    """Plex's home hubs for the user's music libraries (recently played and the like): their
    albums, artists and songs, for Play mode's home."""
    us, client = await _client(db, user, server_id, settings, http, cipher)
    out: dict[str, HubOut] = {}
    for section in us.music_section_keys:
        try:
            found = await client.hubs(section)
        except PlexError:
            continue
        for hub in found:
            hub_id = re.sub(r"\.\d+$", "", str(hub.get("hubIdentifier", "")))
            items = [
                HubItemOut(
                    kind=m["type"],
                    rating_key=int(m["ratingKey"]),
                    title=str(m.get("title") or ""),
                    subtitle=m.get("parentTitle")
                    if m["type"] == "album"
                    else m.get("grandparentTitle"),
                    thumb=m.get("thumb"),
                )
                for m in hub.get("Metadata", [])
                if m.get("type") in {"album", "artist", "track"} and m.get("ratingKey")
            ]
            if not hub_id or not items:
                continue
            if hub_id in out:
                out[hub_id].items.extend(items)
            else:
                out[hub_id] = HubOut(id=hub_id, title=str(hub.get("title") or ""), items=items)
    return list(out.values())


@router.get("/radio/{rating_key}", response_model=StationOut)
async def item_radio(
    server_id: int,
    rating_key: int,
    db: DbDep,
    user: UserDep,
    settings: SettingsDep,
    http: HttpDep,
    cipher: CipherDep,
) -> StationOut:
    """An artist's, an album's or a song's radio, as Plexamp starts it (started with kind
    "station"): an artist's own station, or the library's station 3 from an album or song."""
    _us, client = await _client(db, user, server_id, settings, http, cipher)
    try:
        station = await client.item_station(rating_key)
    except PlexError as exc:
        raise _plex_failed(exc) from exc
    if station is None or not re.match(STATION_PATH, station):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Plex has no radio for this one")
    return StationOut(title="Radio", station=station, thumb=None)


@router.get("/albums/{rating_key}/neighbour", response_model=AlbumNeighbourOut)
async def album_neighbour(
    server_id: int,
    rating_key: int,
    db: DbDep,
    user: UserDep,
    direction: Annotated[str, Query(pattern="^(next|previous)$")] = "next",
    wrap: bool = False,
) -> AlbumNeighbourOut:
    """The artist's album after (or before) this one, by release date (else year): what
    autoplay plays when an album ends. `wrap`: after the newest, the oldest (before the
    oldest, the newest), as long as it's another album. 404: none, or the album has no
    date."""
    us = await get_user_server(db, user, server_id)
    state, cond, where = visible(Album, user.id, us)
    album = await db.scalar(
        select(Album).join(state, cond).where(*where, Album.rating_key == rating_key)
    )
    when = func.coalesce(Album.released, func.make_date(Album.year, 1, 1))
    if album is None or album.artist_rating_key is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Album not found")
    if album.released is None and album.year is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This album has no date")
    its_when = await db.scalar(
        select(when).where(Album.server_id == us.server_id, Album.rating_key == rating_key)
    )
    after = direction == "next"
    order = tuple_(when, Album.rating_key)
    artists = (
        select(Album)
        .join(state, cond)
        .where(*where, Album.artist_rating_key == album.artist_rating_key, when.is_not(None))
        .order_by(*((when, Album.rating_key) if after else (when.desc(), Album.rating_key.desc())))
        .limit(1)
    )
    found = await db.scalar(
        artists.where(
            order > tuple_(its_when, rating_key) if after else order < tuple_(its_when, rating_key)
        )
    )
    if found is None and wrap:
        # Round again: the first one that way (the oldest, or the newest).
        found = await db.scalar(artists.where(Album.rating_key != rating_key))
    if found is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No album there")
    return AlbumNeighbourOut(rating_key=found.rating_key, title=found.title, year=found.year)


@router.get("/recent", response_model=list[HubItemOut])
async def recently_played(
    server_id: int,
    db: DbDep,
    user: UserDep,
    limit: Annotated[int, Query(ge=1, le=60)] = 24,
) -> list[HubItemOut]:
    """The albums played lately, the latest first: from the listening history (every play
    Plex saw, from Plexamp, Plekstender or anywhere, radios and all), each album once."""
    us = await get_user_server(db, user, server_id)
    since = dt.datetime.now(dt.UTC) - dt.timedelta(days=RECENT_DAYS)
    latest = (
        select(Track.album_rating_key.label("album"), func.max(Listen.listened_at).label("at"))
        .join(
            Track,
            and_(Track.server_id == Listen.server_id, Track.rating_key == Listen.rating_key),
        )
        .where(
            Listen.user_id == user.id,
            Listen.server_id == us.server_id,
            Listen.listened_at >= since,
            Listen.duplicate_of.is_(None),
            Track.album_rating_key.is_not(None),
        )
        .group_by(Track.album_rating_key)
        .subquery()
    )
    state, cond, where = visible(Album, user.id, us)
    rows = await db.execute(
        select(Album, Artist.title)
        .join(state, cond)
        .join(latest, latest.c.album == Album.rating_key)
        .outerjoin(
            Artist,
            and_(Artist.server_id == Album.server_id, Artist.rating_key == Album.artist_rating_key),
        )
        .where(*where)
        .order_by(latest.c.at.desc())
        .limit(limit)
    )
    return [
        HubItemOut(kind="album", rating_key=a.rating_key, title=a.title, subtitle=by, thumb=a.thumb)
        for a, by in rows.all()
    ]


@router.get("/tracks/{rating_key}/file-lyrics", response_model=LyricsOut)
async def file_lyrics(
    server_id: int,
    rating_key: int,
    db: DbDep,
    user: UserDep,
) -> LyricsOut:
    """A track's lyrics from its own files (a Lyricsfile, an LRC or text file beside it, or its
    tags), when the music folder is mapped: Plex doesn't read Lyricsfiles, and may not have the
    rest. The player gets Plex's own lyrics straight from Plex, and shows the better of the two."""
    us = await get_user_server(db, user, server_id)
    await visible_track(db, user, us, rating_key)
    kind, lines = await _file_lyrics(db, us.server_id, rating_key)
    if kind == "none":
        return LyricsOut(kind="none", lines=[])
    return LyricsOut(
        kind=kind,
        lines=[
            LyricLineOut(
                time_ms=line.time_ms,
                text=line.text,
                words=[
                    LyricWordOut(time_ms=w.time_ms, text=w.text, end_ms=w.end_ms)
                    for w in line.words
                ],
            )
            for line in lines
        ],
    )


async def _file_lyrics(
    db: AsyncSession, server_id: int, rating_key: int
) -> tuple[LyricsKind, list[LyricLine]]:
    """The song's lyrics from its own files, when the music folder is mapped and the song's
    file is known."""
    server = await db.get(PlexServer, server_id)
    if server is None or not server.local_path_prefix:
        return "none", []
    path = await db.scalar(
        select(MediaFile.path)
        .where(MediaFile.server_id == server_id, MediaFile.rating_key == rating_key)
        .order_by(MediaFile.id)
        .limit(1)
    )
    if path is None:
        return "none", []
    return await asyncio.to_thread(lyrics_from_files, Path(server.local_path_prefix), path)


# --- play queues (kept straight in Plex by the player) -----------------------------------


@router.get("/queue-extras", response_model=QueueExtrasOut)
async def queue_extras(
    server_id: int,
    db: DbDep,
    user: UserDep,
    rating_keys: Annotated[list[int], Query(max_length=200)] = [],  # noqa: B006
    album_keys: Annotated[list[int], Query(max_length=200)] = [],  # noqa: B006
) -> QueueExtrasOut:
    """What Plekstender adds to a play queue's tracks (the player keeps the queue straight in
    Plex): their albums' colours and years, and whose song each cover is."""
    us = await get_user_server(db, user, server_id)
    return await _extras(db, us, set(rating_keys), set(album_keys))
