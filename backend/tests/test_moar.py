"""MOAR!'s memory: what it added (it picks in the player), kept 30 days."""

from __future__ import annotations

import pytest
from fastapi import FastAPI

from tests.fakes import CSRF, FakePlex
from tests.test_sync import owner_with_library


@pytest.mark.db
async def test_moar_remembers_what_the_player_added(app: FastAPI, plex: FakePlex) -> None:
    """MOAR! picks in the player; Plekstender keeps what it added for 30 days."""
    owner, sid = await owner_with_library(app, plex)
    url = f"/api/servers/{sid}/player/moar/seen"
    for key in (303, 301, 303):
        added = await owner.post(url, json={"rating_key": key}, headers=CSRF)
        assert added.status_code == 204, added.text
    assert (await owner.get(url)).json() == {"count": 2, "keys": [301, 303]}
    assert (await owner.delete(url, headers=CSRF)).status_code == 204
    assert (await owner.get(url)).json() == {"count": 0, "keys": []}
