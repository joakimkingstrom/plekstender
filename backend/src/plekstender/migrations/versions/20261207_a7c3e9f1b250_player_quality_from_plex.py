"""the player's quality is Plex's MP3

The player plays straight from Plex now, and what Plex converts music to is MP3. Its quality
setting keeps "as the file is" and the MP3 bitrates; "CD quality" (FLAC that Plekstender made)
is gone. Whoever had chosen it gets MP3 at 320 kbps, the closest left.

Revision ID: a7c3e9f1b250
Revises: d1f6b3c8e479
Create Date: 2026-12-07 12:00:00.000000
"""

from collections.abc import Sequence

from alembic import op

revision: str = "a7c3e9f1b250"
down_revision: str | None = "d1f6b3c8e479"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        UPDATE users
        SET preferences = jsonb_set(preferences, '{player,quality}', '"320"')
        WHERE preferences -> 'player' ->> 'quality' = 'cd'
        """
    )
    op.execute(
        """
        UPDATE users
        SET preferences = jsonb_set(preferences, '{player,quality_mobile}', '"320"')
        WHERE preferences -> 'player' ->> 'quality_mobile' = 'cd'
        """
    )


def downgrade() -> None:
    pass  # (320 is a quality the player had before too)
