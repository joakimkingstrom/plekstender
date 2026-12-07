"""Casting (plekstender.casting): the admin's Cast app. (The Chromecast plays straight from
Plex, as the player does: nothing of the music comes through here.)"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from plekstender import casting, sharing
from plekstender.api.deps import (
    AdminDep,
    DbDep,
    SettingsDep,
    UserDep,
)
from plekstender.config import Settings

router = APIRouter(prefix="/api", tags=["cast"])


class CastOut(BaseModel):
    app_id: str | None = Field(description="The receiver app to start (None: Google's default).")
    receiver: casting.Receiver = Field(description="Whose receiver is chosen.")
    own_app_id: str | None = Field(description="The admin's own app, if they registered one.")
    hosted: str = Field(description="The receiver at plekstender.com's address.")
    hosted_ready: bool = Field(description="plekstender.com's receiver is registered with Google.")
    receivers: list[str] = Field(
        description="This app's own receiver at each of its https addresses (to register)."
    )


@router.get("/cast", response_model=CastOut)
async def get_cast(db: DbDep, _: UserDep, settings: SettingsDep) -> CastOut:
    return _out(await casting.get_settings(db), settings)


def _out(s: casting.CastSettings, settings: Settings) -> CastOut:
    return CastOut(
        app_id=s.effective_app_id(),
        receiver=s.receiver,
        own_app_id=s.app_id,
        hosted=casting.HOSTED_RECEIVER,
        hosted_ready=casting.HOSTED_APP_ID is not None,
        receivers=[a + casting.RECEIVER_PATH for a in sharing.link_addresses(settings)],
    )


@router.put("/admin/cast", response_model=CastOut)
async def put_cast(
    body: casting.CastSettings, db: DbDep, _: AdminDep, settings: SettingsDep
) -> CastOut:
    if body.receiver == "own" and not body.app_id:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "Your own receiver needs its application ID."
        )
    await casting.set_settings(db, body)
    await db.commit()
    return _out(body, settings)
