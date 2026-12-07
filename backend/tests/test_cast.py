"""Casting: the admin's Cast app (and the receiver's address to register). The Chromecast
plays straight from Plex: no links of Plekstender's for it any more."""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from fastapi import FastAPI
from sqlalchemy import text

from plekstender import casting, origins
from plekstender.db import get_sessionmaker
from tests.fakes import CSRF, FakePlex
from tests.test_sync import owner_with_library

pytestmark = pytest.mark.db


@pytest.fixture(autouse=True)
def _fresh() -> Iterator[None]:
    yield
    origins.forget()


async def test_casting(app: FastAPI, plex: FakePlex) -> None:
    plex.library.part_files = {300: b"paranoid android"}
    owner, sid = await owner_with_library(app, plex)

    # By default plekstender.com's receiver (Google's default while it isn't registered);
    # this app's own receiver's address at each https address, for an admin's own.
    origins.add("https://music.example.org")
    cast = (await owner.get("/api/cast")).json()
    assert cast == {
        "app_id": casting.HOSTED_APP_ID,
        "receiver": "plekstender",
        "own_app_id": None,
        "hosted": "https://plekstender.com/cast/receiver.html",
        "hosted_ready": casting.HOSTED_APP_ID is not None,
        "receivers": ["https://music.example.org/cast/receiver.html"],
    }
    bad = await owner.put(
        "/api/admin/cast", json={"receiver": "own", "app_id": "nope"}, headers=CSRF
    )
    assert bad.status_code == 422
    no_id = await owner.put("/api/admin/cast", json={"receiver": "own"}, headers=CSRF)
    assert no_id.status_code == 422
    put = await owner.put(
        "/api/admin/cast", json={"receiver": "own", "app_id": "A1B2C3D4"}, headers=CSRF
    )
    assert put.status_code == 200 and put.json()["app_id"] == "A1B2C3D4"
    # Google's: no app to start; the admin's own id is kept for later.
    google = await owner.put(
        "/api/admin/cast", json={"receiver": "google", "app_id": "A1B2C3D4"}, headers=CSRF
    )
    assert (google.json()["app_id"], google.json()["own_app_id"]) == (None, "A1B2C3D4")
    # Saved before there was a choice: an app id was the admin's own.
    async with get_sessionmaker()() as db:
        await casting.set_settings(db, casting.CastSettings(app_id="0F0F0F0F"))
        await db.execute(
            text("UPDATE instance_settings SET value = value - 'receiver' WHERE key = 'casting'")
        )
        await db.commit()
    assert (await owner.get("/api/cast")).json()["app_id"] == "0F0F0F0F"

    # (No links through Plekstender: the Chromecast plays from Plex.)
    gone = await owner.post(
        f"/api/servers/{sid}/cast/media", json={"rating_key": 300}, headers=CSRF
    )
    assert gone.status_code in (404, 405)
