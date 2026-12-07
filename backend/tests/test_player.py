"""The player's server side: a mix tape tried out, stations and radios, hubs, what Plekstender
adds to a play queue (the player keeps the queue straight in Plex), lyrics in files, and the
way straight to Plex."""

from __future__ import annotations

import datetime as dt
import re
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select

from plekstender.config import get_settings
from plekstender.db import get_sessionmaker
from plekstender.db.models import AlbumColour, PlexServer, SongCover, Track
from tests.fakes import CSRF, FakePlex, sign_in
from tests.test_sync import connect, owner_with_library, run_queued_syncs

pytestmark = pytest.mark.db

PLAYER = "test-player-0001"
HEAD = {**CSRF, "X-Plekstender-Player": PLAYER}


async def test_a_mix_tape_tried_out_with_ranges(app: FastAPI, plex: FakePlex) -> None:
    """A mix tape tried out before it's shared plays through Plekstender, as its listeners
    get it (the player itself plays from Plex: there's no stream of its own)."""
    data = bytes(range(256)) * 40
    plex.library.part_files = {300: data}
    owner, sid = await owner_with_library(app, plex)
    url = f"/api/servers/{sid}/mixes/try/300"
    gone = await owner.get(f"/api/servers/{sid}/player/tracks/300/stream?player={PLAYER}")
    assert gone.status_code in (404, 405)

    whole = await owner.get(url)
    assert whole.status_code == 200, whole.text
    assert whole.content == data
    assert whole.headers["content-type"] == "audio/flac"
    assert whole.headers["accept-ranges"] == "bytes"
    assert "srv-owner" not in whole.text  # the token stays on the server

    part = await owner.get(url, headers={"Range": "bytes=1000-1099"})
    assert part.status_code == 206
    assert part.content == data[1000:1100]
    assert part.headers["content-range"] == f"bytes 1000-1099/{len(data)}"

    bad = await owner.get(url, headers={"Range": "lines=1-2"})
    assert bad.status_code == 416
    past = await owner.get(url, headers={"Range": "bytes=99999-"})
    assert past.status_code == 416
    missing = await owner.get(f"/api/servers/{sid}/mixes/try/999")
    assert missing.status_code == 404


async def test_stream_only_what_the_user_can_see(app: FastAPI, plex: FakePlex) -> None:
    plex.library.part_files = {305: b"secret", 304: b"shared"}
    await owner_with_library(app, plex)
    friend, _ = await sign_in(app, plex, "friend-token")
    sid = await connect(friend)
    await run_queued_syncs()
    base = f"/api/servers/{sid}/mixes/try"
    assert (await friend.get(f"{base}/304")).status_code == 200
    # Hidden from this user in Plex: not streamed to them either.
    assert (await friend.get(f"{base}/305")).status_code == 404


async def test_stations(app: FastAPI, plex: FakePlex) -> None:
    owner, sid = await owner_with_library(app, plex)
    resp = await owner.get(f"/api/servers/{sid}/player/stations")
    assert resp.status_code == 200, resp.text
    # Not Genre Radio (a choice inside it comes later), nor keys from elsewhere.
    assert [s["title"] for s in resp.json()] == [
        "Library Radio",
        "Deep Cuts Radio",
        "Random Album Radio",
    ]
    assert resp.json()[0]["station"] == "/library/sections/3/stations/1"


async def test_stream_tries_a_fresh_connection(app: FastAPI, plex: FakePlex) -> None:
    """A kept connection Plex has closed fails at once: the stream is opened again."""
    data = b"abc" * 1000
    plex.library.part_files = {300: data}
    owner, sid = await owner_with_library(app, plex)
    real = plex.library.part_request
    fails = {"left": 1}

    def flaky(request: httpx.Request) -> httpx.Response:
        if fails["left"]:
            fails["left"] -= 1
            raise httpx.RemoteProtocolError("Server disconnected without sending a response.")
        return real(request)

    for r in plex.router.routes:
        if r.pattern and "library/parts" in str(r.pattern):
            r.side_effect = flaky
    resp = await owner.get(f"/api/servers/{sid}/mixes/try/300")
    assert resp.status_code == 200 and resp.content == data
    # Twice in a row: it gives up and says so.
    fails["left"] = 2
    again = await owner.get(f"/api/servers/{sid}/mixes/try/300")
    assert again.status_code == 502


async def test_an_items_own_radio(app: FastAPI, plex: FakePlex) -> None:
    """Radios as Plexamp starts them: an artist's is the station Plex keeps for it; an album's
    or a song's is the library's station 3, from it."""
    owner, sid = await owner_with_library(app, plex)
    resp = await owner.get(f"/api/servers/{sid}/player/radio/100")
    assert resp.status_code == 200, resp.text
    station = resp.json()["station"]
    assert station == "/library/metadata/100/station/9f1c2d3e-0000-4a5b-8c7d-000000000100"

    # An album, or a song: the library's station 3, from it, with a new id each time.
    song = (await owner.get(f"/api/servers/{sid}/player/radio/300")).json()["station"]
    assert re.fullmatch(r"/library/sections/3/stations/3/300/[0-9a-f-]{36}", song)
    album = (await owner.get(f"/api/servers/{sid}/player/radio/200")).json()["station"]
    assert re.fullmatch(r"/library/sections/3/stations/3/200/[0-9a-f-]{36}", album)
    assert (await owner.get(f"/api/servers/{sid}/player/radio/200")).json()["station"] != album

    # An artist Plex keeps no station for.
    assert (await owner.get(f"/api/servers/{sid}/player/radio/102")).status_code == 404


async def test_queue_extras_colours_and_years(app: FastAPI, plex: FakePlex) -> None:
    """For the app's colours from what's playing: a queue's albums' colours, when worked out;
    and their years, shown after the album's title."""
    owner, sid = await owner_with_library(app, plex)
    async with get_sessionmaker()() as db:
        server_id = (await db.scalars(select(PlexServer.id))).one()
        db.add(
            AlbumColour(
                server_id=server_id,
                rating_key=200,
                thumb="/library/metadata/200/thumb/1",
                hex="#3e63dd",
                checked_at=dt.datetime.now(dt.UTC),
            )
        )
        await db.commit()
    got = await owner.get(
        f"/api/servers/{sid}/player/queue-extras",
        params={"rating_keys": [300, 302], "album_keys": [200, 201, 999]},
    )
    assert got.status_code == 200, got.text
    albums = {a["rating_key"]: (a["colour"], a["year"]) for a in got.json()["albums"]}
    assert albums == {200: ("#3e63dd", 1997), 201: (None, 2017)}  # (999: not known)
    assert got.json()["covers"] == []
    # Nothing asked: nothing.
    empty = await owner.get(f"/api/servers/{sid}/player/queue-extras")
    assert empty.json() == {"albums": [], "covers": []}
    # The queues themselves are the player's, straight with Plex.
    gone = await owner.post(f"/api/servers/{sid}/player/queues", json={}, headers=HEAD)
    assert gone.status_code in (404, 405)


async def test_lyrics_from_the_files(app: FastAPI, plex: FakePlex, tmp_path: Path) -> None:
    """With the music folder mapped, a track's own lyrics (a word-synced Lyricsfile, which
    Plex doesn't read; plain text beside another); none without. Plex's own the player reads
    from Plex itself, so Plex isn't asked."""
    from sqlalchemy import update

    from plekstender.db.models import MediaFile

    owner, sid = await owner_with_library(app, plex)
    (tmp_path / "a").mkdir()
    (tmp_path / "a" / "01 Rain.lyricsfile.yaml").write_text(
        "version: '1.0'\n"
        "lines:\n"
        "  - start_ms: 1000\n"
        "    text: Rain down\n"
        "    words:\n"
        "      - {start_ms: 1000, text: 'Rain '}\n"
        "      - {start_ms: 1500, text: down}\n"
        "  - start_ms: 4000\n"
        "    text: On me\n"
    )
    (tmp_path / "a" / "02 Plain.txt").write_text("Just words\n")
    async with get_sessionmaker()() as db:
        server = await db.scalar(select(PlexServer))
        assert server is not None
        await db.execute(update(PlexServer).values(local_path_prefix=str(tmp_path)))
        for key, name in ((300, "a/01 Rain.flac"), (301, "a/02 Plain.flac")):
            db.add(
                MediaFile(
                    server_id=server.id, path=name, size=1, mtime=1.0, tags={}, rating_key=key
                )
            )
        await db.commit()
    asked = plex.router.get(url__regex=r".*/library/streams/\d+$").mock(
        return_value=httpx.Response(200, text="[00:02.00]From Plex")
    )

    resp = await owner.get(f"/api/servers/{sid}/player/tracks/300/file-lyrics")
    assert resp.json() == {
        "kind": "word",
        "lines": [
            {
                "time_ms": 1000,
                "text": "Rain down",
                "words": [
                    {"time_ms": 1000, "text": "Rain", "end_ms": None},
                    {"time_ms": 1500, "text": "down", "end_ms": None},
                ],
            },
            {"time_ms": 4000, "text": "On me", "words": []},
        ],
    }
    plain = await owner.get(f"/api/servers/{sid}/player/tracks/301/file-lyrics")
    assert plain.json() == {
        "kind": "plain",
        "lines": [{"time_ms": None, "text": "Just words", "words": []}],
    }
    # A track with no file of its own known: none. Plex is never asked.
    none = await owner.get(f"/api/servers/{sid}/player/tracks/302/file-lyrics")
    assert none.json() == {"kind": "none", "lines": []}
    assert not asked.called
    gone = await owner.get(f"/api/servers/{sid}/player/tracks/300/lyrics")
    assert gone.status_code == 404


async def test_home_hubs(app: FastAPI, plex: FakePlex) -> None:
    """Plex's home hubs (recently played…): their albums, artists and songs, by hub."""
    owner, sid = await owner_with_library(app, plex)
    resp = await owner.get(f"/api/servers/{sid}/player/hubs")
    assert resp.status_code == 200, resp.text
    hubs = {h["id"]: h for h in resp.json()}
    assert "music.recent.added" not in hubs  # (empty)
    played = hubs["music.recent.played"]
    assert played["title"] == "Recently Played"
    assert [(i["kind"], i["rating_key"], i["subtitle"]) for i in played["items"]] == [
        ("album", 201, "Radiohead"),
        ("album", 200, "Radiohead"),
    ]


async def test_a_cover_says_whose_song_it_is(app: FastAPI, plex: FakePlex) -> None:
    """A song Cover songs found to be a cover says whose song it is, for a queue (for now
    playing's note); one still waiting to hear whose, or not a cover, says nothing."""
    owner, sid = await owner_with_library(app, plex)
    async with get_sessionmaker()() as db:
        songs = {t.rating_key: t for t in await db.scalars(select(Track))}
        now = dt.datetime.now(dt.UTC)
        db.add_all([
            # (Say it were a cover of Portishead's Glory Box: the original's in the library.)
            SongCover(artist_key=songs[302].artist_key, title_norm=songs[302].title_norm,
                      status="cover", original_artist="Portishead", original_title="Glory Box",
                      original_url="https://secondhandsongs.com/work/1", checked_at=now),
            SongCover(artist_key=songs[303].artist_key, title_norm=songs[303].title_norm,
                      status="cover", original_artist=None, checked_at=now),
        ])  # fmt: skip
        await db.commit()
    got = await owner.get(
        f"/api/servers/{sid}/player/queue-extras", params={"rating_keys": [302, 303, 300]}
    )
    found = {c["rating_key"]: c["cover_of"] for c in got.json()["covers"]}
    assert found[302]["artist"] == "Portishead" and found[302]["title"] == "Glory Box"
    assert 303 not in found and 300 not in found
    # Where the original is in the library (Now playing's note links there).
    assert (found[302]["artist_rating_key"], found[302]["original_album_rating_key"]) == (101, 202)


async def test_recently_played_albums(app: FastAPI, plex: FakePlex) -> None:
    """Play home's Recently played: the albums of the latest listens, each once, latest first."""
    import datetime as dt

    from sqlalchemy import select

    from plekstender.db import get_sessionmaker
    from plekstender.db.models import Listen, PlexServer, User

    owner, sid = await owner_with_library(app, plex)
    now = dt.datetime.now(dt.UTC)
    async with get_sessionmaker()() as db:
        user_id = await db.scalar(select(User.id).where(User.username == "owner"))
        server_id = await db.scalar(select(PlexServer.id))
        assert user_id is not None and server_id is not None
        for key, hours in ((300, 30), (303, 2), (301, 5), (304, 24 * 200)):  # (304: too long ago)
            db.add(
                Listen(
                    user_id=user_id, listened_at=now - dt.timedelta(hours=hours), source="plex",
                    artist_name="x", track_name="y", artist_key="x", track_key="y",
                    server_id=server_id, rating_key=key,
                )
            )  # fmt: skip
        await db.commit()
    got = (await owner.get(f"/api/servers/{sid}/player/recent")).json()
    # OKNOTOK (303, 2 hours ago), then OK Computer (301 five hours ago, 300 before that: once).
    assert [(a["rating_key"], a["title"]) for a in got] == [
        (201, "OK Computer OKNOTOK"),
        (200, "OK Computer"),
    ]
    assert got[0]["subtitle"] == "Radiohead"


async def test_straight_from_plex(app: FastAPI, plex: FakePlex) -> None:
    """A player that plays straight from Plex gets Plex's addresses (its own network's first,
    not the relay) and a short-lived token for that server only, never the person's own."""
    owner, sid = await owner_with_library(app, plex)
    got = await owner.post(f"/api/servers/{sid}/player/direct", headers=CSRF)
    assert got.status_code == 200, got.text
    assert got.headers["cache-control"] == "no-store"
    body = got.json()
    assert body == {
        "connections": [{"uri": "https://10-0-0-2.abc.plex.direct:32400", "local": True}],
        "token": "transient-srv-owner",
        "client": get_settings().plex_client_identifier,
        "machine": "home-machine",
    }
    # Plex with no token to give: none (and nothing plays).
    plex.router.get("https://10-0-0-2.abc.plex.direct:32400/security/token").mock(
        return_value=httpx.Response(500)
    )
    assert (await owner.post(f"/api/servers/{sid}/player/direct", headers=CSRF)).json()[
        "token"
    ] is None
    # Only one's own server, and not without the CSRF header.
    assert (await owner.post("/api/servers/999/player/direct", headers=CSRF)).status_code == 404
    assert (await owner.post(f"/api/servers/{sid}/player/direct")).status_code == 403


async def test_the_track_table(app: FastAPI, plex: FakePlex) -> None:
    """Every track the person can see, by column, for the player's DJs; asked again with its
    version, 304 until something changes."""
    owner, sid = await owner_with_library(app, plex)
    url = f"/api/servers/{sid}/player/track-table"
    got = await owner.get(url)
    assert got.status_code == 200, got.text
    t = got.json()
    tracks = t["tracks"]
    assert tracks["key"] == [300, 301, 302, 303, 304, 305]
    assert all(len(col) == 6 for col in tracks.values())
    assert t["sections"] == ["3"] and set(tracks["section"]) == {0}
    at = tracks["key"].index(300)
    assert (tracks["title"][at], tracks["artist"][at], tracks["album"][at]) == (
        "Paranoid Android",
        100,
        200,
    )
    assert tracks["rating"][at] == 10.0 and tracks["plays"][at] == 5
    assert tracks["heard"][at] is not None and tracks["heard"][tracks["key"].index(301)] is None
    assert tracks["title_norm"][tracks["key"].index(302)] == tracks["title_norm"][1]  # (versions)
    assert tracks["energy"][at] is not None  # (its moods, styles and genres, its album's)
    assert t["by"][tracks["by"][at]] and tracks["by"][at] == tracks["by"][1]  # (both Radiohead)
    assert dict(zip(t["albums"]["key"], t["albums"]["year"], strict=True))[200] == 1997
    assert dict(zip(t["artists"]["key"], t["artists"]["name"], strict=True))[101] == "Portishead"

    etag = got.headers["etag"]
    assert etag == f'"{t["version"]}"'
    again = await owner.get(url, headers={"If-None-Match": etag})
    assert again.status_code == 304 and not again.content

    # Another person sees only what Plex lets them.
    friend, _ = await sign_in(app, plex, "friend-token")
    fsid = await connect(friend)
    await run_queued_syncs()
    theirs = (await friend.get(f"/api/servers/{fsid}/player/track-table")).json()
    assert 305 not in theirs["tracks"]["key"]
    assert theirs["tracks"]["rating"][theirs["tracks"]["key"].index(304)] == 6.0
