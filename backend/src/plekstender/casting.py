"""Casting (Play: to a Chromecast): the admin's Cast app.

The receiver is the page the Chromecast shows: Plekstender's screen (the cover, what's playing,
karaoke). By default it's the one at plekstender.com, registered with Google once for every
Plekstender: nothing to set up, but the Chromecast has to reach plekstender.com, and that site
uptime can't be guaranteed. The admin can instead register their own (this app's own copy, at
/cast/receiver.html, with an app id from Google's Cast developer console), or use Google's
default receiver: the music with Google's own simple screen, no karaoke. Either way the music
and covers come straight from Plex: the player hands the Chromecast their Plex addresses, with
its short-lived token for that server only.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from plekstender.db.instance import get_instance_value, put_instance_value

KEY = "casting"
RECEIVER_PATH = "/cast/receiver.html"
# The receiver at plekstender.com, registered (and published) with Google once for everyone.
# (Published by the project; None would make "plekstender" Google's default receiver.)
HOSTED_RECEIVER = "https://plekstender.com/cast/receiver.html"
HOSTED_APP_ID: str | None = "31F5A9DE"

Receiver = Literal["plekstender", "own", "google"]


class CastSettings(BaseModel):
    receiver: Receiver = Field(
        default="plekstender",
        description="plekstender: the receiver at plekstender.com; own: the admin's own app "
        "(app_id); google: Google's default receiver (audio, Google's simple screen).",
    )
    app_id: str | None = Field(
        default=None,
        pattern=r"^[0-9A-F]{8}$",
        description="The admin's own Cast app's id from Google's Cast developer console "
        "(8 characters).",
    )

    def effective_app_id(self) -> str | None:
        """The app a Chromecast is asked to start (None: Google's default receiver)."""
        if self.receiver == "own":
            return self.app_id
        return HOSTED_APP_ID if self.receiver == "plekstender" else None


async def get_settings(db: AsyncSession) -> CastSettings:
    stored = await get_instance_value(db, KEY) or {}
    # (Saved before there was a choice: an app id meant the admin's own.)
    if "receiver" not in stored and stored.get("app_id"):
        stored = {**stored, "receiver": "own"}
    try:
        return CastSettings.model_validate(stored)
    except ValidationError:
        return CastSettings()


async def set_settings(db: AsyncSession, value: CastSettings) -> None:
    await put_instance_value(db, KEY, value.model_dump())
