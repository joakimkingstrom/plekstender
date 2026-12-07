"""MOAR! (the bar and now playing): what it has added lately, kept 30 days and left out (it picks
in the player)."""

from __future__ import annotations

from fastapi import APIRouter, Response, status

from plekstender.api.deps import DbDep, UserDep
from plekstender.api.routes.servers import get_user_server
from plekstender.api.schemas import MoarAddedIn, MoarSeenOut
from plekstender.player import moar

router = APIRouter(prefix="/api/servers/{server_id}/player/moar", tags=["player"])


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
