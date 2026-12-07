"""Plekstender's radio: the stations (four ready-made, given out once, each with a picture in
a playlist image look), and a station's source for the player's DJ (which picks in the
player)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI

from plekstender.playlists import images
from tests.fakes import CSRF, FakePlex
from tests.test_playlist_art import bundled_font  # noqa: F401 - (a fixture, used by name)
from tests.test_sync import owner_with_library


@pytest.mark.db
async def test_stations(app: FastAPI, plex: FakePlex) -> None:
    owner, sid = await owner_with_library(app, plex)
    url = f"/api/servers/{sid}/radio/stations"
    first = (await owner.get(url)).json()
    assert [(s["ready_made"], s["name"]) for s in first] == [
        ("library", "Your library, tuned"),
        ("real", "Real radio"),
        ("rediscover", "Rediscover"),
    ]
    assert first[1]["rules"] == {"queue": "next", "skip": False, "back": False}
    assert first[2]["source"]["kind"] == "rediscover"

    # Deleted, a ready-made one stays gone.
    assert (await owner.delete(f"{url}/{first[1]['id']}", headers=CSRF)).status_code == 204
    assert len((await owner.get(url)).json()) == 2

    body: dict[str, Any] = {
        "name": "Calm, no Radiohead",
        "source": {"kind": "library"},
        "dj": "none",
        "left_out": [{"kind": "artist", "key": 100, "name": "Radiohead"}],
        "dials": {"energy": -2, "popularity": 0, "rating": 0},
        "rules": {"queue": "hidden", "skip": True, "back": False},
    }
    made = await owner.post(url, json=body, headers=CSRF)
    assert made.status_code == 201, made.text
    station = made.json()
    assert station["left_out"][0]["name"] == "Radiohead" and station["ready_made"] is None
    edited = await owner.put(f"{url}/{station['id']}", json={**body, "dj": "arc"}, headers=CSRF)
    assert edited.json()["dj"] == "arc"
    assert [s["name"] for s in (await owner.get(url)).json()][-1] == "Calm, no Radiohead"
    assert (await owner.put(f"{url}/999999", json=body, headers=CSRF)).status_code == 404


@pytest.mark.db
@pytest.mark.usefixtures("bundled_font")
async def test_a_station_has_a_picture(
    app: FastAPI, plex: FakePlex, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def font_file(*_args: Any) -> Path:
        return tmp_path / "unused.ttf"  # (Pillow's own font is drawn instead)

    monkeypatch.setattr(images, "font_file", font_file)
    owner, sid = await owner_with_library(app, plex)
    url = f"/api/servers/{sid}/radio/stations"
    station = (await owner.get(url)).json()[0]
    assert station["picture_preset"] is None  # (the server's default look)
    picture = await owner.get(f"{url}/{station['id']}/picture?size=200")
    assert picture.status_code == 200, picture.text
    assert picture.content[:2] == b"\xff\xd8"  # (a JPEG)
    # Drawn once, then kept: the same again.
    assert (await owner.get(f"{url}/{station['id']}/picture?size=200")).content == picture.content

    # In another look.
    looks = (await owner.get(f"/api/servers/{sid}/playlist-art/presets")).json()
    other = next(p for p in looks if not p["is_default"])
    body = {**station, "picture_preset": other["id"], "picture": 7}
    edited = await owner.put(f"{url}/{station['id']}", json=body, headers=CSRF)
    assert edited.json()["picture_preset"] == other["id"]
    again = await owner.get(f"{url}/{station['id']}/picture?size=200")
    assert again.status_code == 200 and again.content != picture.content

    # In colours of its own (the look's three, changed): drawn in them, and kept with it.
    coloured = {**edited.json(), "picture_colours": ["#123456", "#abcdef", "#00ff88"]}
    saved = await owner.put(f"{url}/{station['id']}", json=coloured, headers=CSRF)
    assert saved.json()["picture_colours"] == ["#123456", "#abcdef", "#00ff88"]
    recoloured = await owner.get(f"{url}/{station['id']}/picture?size=200")
    assert recoloured.status_code == 200 and recoloured.content != again.content
    for bad in (["#123456"], ["red", "#abcdef", "#00ff88"]):
        refused = await owner.put(
            f"{url}/{station['id']}", json={**coloured, "picture_colours": bad}, headers=CSRF
        )
        assert refused.status_code == 422
    assert (await owner.get(f"{url}/999999/picture")).status_code == 404


@pytest.mark.db
async def test_not_heard_in_ten_years(
    app: FastAPI, plex: FakePlex, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Not heard in 10 years: given out to those with stations already (once), listed only
    with enough songs for it, and playing those songs."""
    from sqlalchemy import text

    from plekstender.api.routes import radio as routes
    from plekstender.db import get_sessionmaker

    owner, sid = await owner_with_library(app, plex)
    user_id = (await owner.get("/api/auth/me")).json()["id"]
    url = f"/api/servers/{sid}/radio/stations"
    # Not listed while there's too little for it.
    assert [s["ready_made"] for s in (await owner.get(url)).json()] == [
        "library",
        "real",
        "rediscover",
    ]
    # Someone given the first three before it was added: given it once, after the others.
    async with get_sessionmaker()() as db:
        await db.execute(text("DELETE FROM radio_stations WHERE ready_made = 'unheard'"))
        await db.execute(
            text("UPDATE user_servers SET ready_made_given = NULL WHERE user_id = :u"),
            {"u": user_id},
        )
        await db.commit()
    await owner.get(url)
    async with get_sessionmaker()() as db:
        given = await db.scalar(
            text("SELECT count(*) FROM radio_stations WHERE ready_made = 'unheard'")
        )
        assert given == 1

    # Two tracks last played eleven years ago (more than enough, here).
    monkeypatch.setattr(routes, "LONG_UNHEARD_ENOUGH", 2)
    routes._unheard.clear()
    async with get_sessionmaker()() as db:
        keys = list(
            await db.scalars(
                text(
                    "SELECT s.rating_key FROM user_item_state s JOIN tracks t"
                    " ON t.server_id = s.server_id AND t.rating_key = s.rating_key"
                    " WHERE s.user_id = :u ORDER BY s.rating_key LIMIT 2"
                ),
                {"u": user_id},
            )
        )
        await db.execute(
            text(
                "UPDATE user_item_state SET view_count = 3,"
                " last_viewed_at = now() - interval '11 years'"
                " WHERE user_id = :u AND rating_key = ANY(:keys)"
            ),
            {"u": user_id, "keys": keys},
        )
        await db.commit()
    stations = (await owner.get(url)).json()
    unheard = stations[-1]
    assert (unheard["ready_made"], unheard["name"], unheard["source"]["kind"]) == (
        "unheard",
        "Not heard in 10 years",
        "unheard",
    )
    # Playing those tracks.
    got = await owner.post(
        f"/api/servers/{sid}/radio/source",
        json={"source": {"kind": "unheard"}, "dj": "none"},
        headers=CSRF,
    )
    assert got.status_code == 200, got.text
    assert sorted(got.json()["keys"]) == sorted(keys)

    # Deleted, it stays gone.
    await owner.delete(f"{url}/{unheard['id']}", headers=CSRF)
    assert "unheard" not in [s["ready_made"] for s in (await owner.get(url)).json()]


@pytest.mark.db
async def test_a_stations_source(app: FastAPI, plex: FakePlex) -> None:
    """What the player's DJ picks from: one version of each track, without what's left out."""
    owner, sid = await owner_with_library(app, plex)
    url = f"/api/servers/{sid}/radio/source"
    whole = await owner.post(url, json={"source": {"kind": "library"}}, headers=CSRF)
    assert whole.status_code == 200, whole.text
    keys = whole.json()["keys"]
    # Karma Police once (301, the earlier release; not 302, its remaster).
    assert sorted(keys) == [300, 301, 303, 304, 305]
    # An artist's station plays from the whole library too (it starts there).
    artist = await owner.post(url, json={"source": {"kind": "artist", "ref": 101}}, headers=CSRF)
    assert sorted(artist.json()["keys"]) == sorted(keys)
    # Left out: Radiohead.
    calm = {
        "source": {"kind": "library"},
        "left_out": [{"kind": "artist", "key": 100, "name": "R"}],
    }
    assert sorted((await owner.post(url, json=calm, headers=CSRF)).json()["keys"]) == [304, 305]
    # A playlist that isn't theirs: nothing.
    none = await owner.post(url, json={"source": {"kind": "playlist", "ref": 999}}, headers=CSRF)
    assert none.json() == {"keys": []}
