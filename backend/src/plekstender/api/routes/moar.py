"""MOAR! (the bar and now playing): one more song like this one, next."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Response, status

from plekstender.api.deps import CipherDep, DbDep, HttpDep, SettingsDep, UserDep
from plekstender.api.routes.servers import get_user_server, server_client
from plekstender.api.schemas import MoarAddedIn, MoarIn, MoarOut, MoarSeenOut, PlayerSettings
from plekstender.player import moar

router = APIRouter(prefix="/api/servers/{server_id}/player/moar", tags=["player"])


@router.post("", response_model=MoarOut)
async def moar_pick(
    server_id: int,
    body: MoarIn,
    db: DbDep,
    user: UserDep,
    settings: SettingsDep,
    http: HttpDep,
    cipher: CipherDep,
) -> MoarOut:
    """The song MOAR! adds after this one, by the person's MOAR! settings (it's remembered,
    and left out for 30 days). 404: nothing new to add."""
    us = await get_user_server(db, user, server_id)
    client = server_client(us, cipher, settings, http)
    prefs = PlayerSettings.model_validate((user.preferences or {}).get("player") or {})
    found = await moar.pick(
        db,
        client,
        us,
        user.id,
        body.rating_key,
        prefs.moar_mode,
        prefs.moar_pick,
        set(body.exclude),
    )
    if found is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "MOAR! has nothing new to add for this one")
    return MoarOut(rating_key=found.rating_key, title=found.title, artist=found.artist)


@router.get("/seen", response_model=MoarSeenOut)
async def moar_seen(server_id: int, db: DbDep, user: UserDep) -> MoarSeenOut:
    us = await get_user_server(db, user, server_id)
    """What MOAR! has added in the last 30 days (the player leaves those out)."""
    keys = await moar.seen(db, user.id, us.server_id)
    await db.commit()
    return MoarSeenOut(count=len(keys), keys=sorted(keys))


@router.post("/seen", status_code=status.HTTP_204_NO_CONTENT)
async def moar_added(server_id: int, body: MoarAddedIn, db: DbDep, user: UserDep) -> Response:
    """MOAR! (picking in the player) added this song: it's left out for 30 days."""
    us = await get_user_server(db, user, server_id)
    await moar.remember(db, user.id, us.server_id, body.rating_key)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/seen", status_code=status.HTTP_204_NO_CONTENT)
async def moar_forget(server_id: int, db: DbDep, user: UserDep) -> Response:
    """Forget what MOAR! has added (it may pick those again)."""
    us = await get_user_server(db, user, server_id)
    await moar.forget(db, user.id, us.server_id)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
