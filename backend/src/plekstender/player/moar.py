"""MOAR!'s memory: the tracks it added (it picks in the player: player/dj/moar.ts), kept 30
days and left out of its picks."""

from __future__ import annotations

import datetime as dt

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from plekstender.db.models import MoarAdded

KEEP = dt.timedelta(days=30)


async def seen(db: AsyncSession, user_id: int, server_id: int) -> set[int]:
    """What MOAR! added for them lately (older ones are forgotten here)."""
    await db.execute(
        delete(MoarAdded).where(
            MoarAdded.user_id == user_id, MoarAdded.added_at < dt.datetime.now(dt.UTC) - KEEP
        )
    )
    return set(
        await db.scalars(
            select(MoarAdded.rating_key).where(
                MoarAdded.user_id == user_id, MoarAdded.server_id == server_id
            )
        )
    )


async def remember(db: AsyncSession, user_id: int, server_id: int, rating_key: int) -> None:
    stmt = insert(MoarAdded).values(
        user_id=user_id, server_id=server_id, rating_key=rating_key, added_at=func.now()
    )
    await db.execute(
        stmt.on_conflict_do_update(
            index_elements=["user_id", "server_id", "rating_key"], set_={"added_at": func.now()}
        )
    )


async def forget(db: AsyncSession, user_id: int, server_id: int) -> None:
    await db.execute(
        delete(MoarAdded).where(MoarAdded.user_id == user_id, MoarAdded.server_id == server_id)
    )
