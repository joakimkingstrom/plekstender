"""The player (Play mode), previews and the intro game, radio stations and MOAR!"""

from __future__ import annotations

import datetime as dt
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints

from plekstender.api.schemas.library import CoverOf
from plekstender.playlists.definition import Dials


class PreviewOut(BaseModel):
    rating_key: int
    url: str = Field(description="The clip (AAC in MP4, 40 seconds).")
    start_ms: int = Field(description="Where the music starts in the clip (after silence).")
    quiet_intro: bool = Field(description="Silent or near-silent for 8 seconds or more.")


class TableArtists(BaseModel):
    key: list[int]
    name: list[str | None]


class TableAlbums(BaseModel):
    key: list[int]
    year: list[int | None]


class TableTracks(BaseModel):
    """One list per column, each track at the same place in each."""

    key: list[int]
    section: list[int] = Field(description="Its library: a place in `sections`.")
    artist: list[int | None]
    album: list[int | None]
    title: list[str]
    title_norm: list[str] = Field(description="The title it's matched by across versions.")
    credit: list[str | None] = Field(
        description="The artist it's credited to, when not the album's artist."
    )
    by: list[int | None] = Field(
        description="Who it's by, matched across albums (compilations too): a place in `by`."
    )
    popularity: list[int] = Field(description="Last.fm listeners (0: not known).")
    rating: list[float | None] = Field(description="The person's, 0-10.")
    energy: list[float | None] = Field(description="-1 calm ... 1 loud, when anything says.")
    heard: list[int | None] = Field(
        description="When last heard (Plex's last play or a listen in the history), Unix seconds."
    )
    plays: list[int] = Field(description="How often (Plex's plays or the history's listens).")


class TrackTableOut(BaseModel):
    """What the player's DJs need to know of every track the person can see, by column."""

    version: str = Field(description="Asked again with it (If-None-Match): 304 if unchanged.")
    sections: list[str]
    by: list[str] = Field(description="Who tracks are by, as matched across albums.")
    artists: TableArtists
    albums: TableAlbums
    tracks: TableTracks


class QueueAlbumExtra(BaseModel):
    """What Plekstender knows of an album in a play queue, beyond what Plex gives."""

    rating_key: int
    colour: str | None = Field(
        default=None, description="Its cover's main colour (#rrggbb), when worked out."
    )
    year: int | None = None


class QueueTrackExtra(BaseModel):
    rating_key: int
    cover_of: CoverOf = Field(description="A cover (Cover songs): whose song it is.")


class QueueExtrasOut(BaseModel):
    """What Plekstender adds to the tracks of a play queue the player keeps straight in Plex:
    their albums' colours and years, and whose song each cover is. Only what it knows."""

    albums: list[QueueAlbumExtra]
    covers: list[QueueTrackExtra]


PLAYER_ID = r"^[A-Za-z0-9-]{8,64}$"
# A Plex mix's key (its tracks), as Plex gives it: a library path, with a query at most.
MIX_PATH = r"^/(library|playlists|hubs)/[A-Za-z0-9/_.,-]+(\?[A-Za-z0-9=&%_.,:-]*)?$"


class PlexMixOut(BaseModel):
    """One of Plex's own mixes for the library ("Mixes for you"), played as Plexamp plays it."""

    title: str
    key: str = Field(description="Its tracks, as Plex gives them (to play, or keep).")
    subtitle: str | None = None
    thumb: str | None = Field(default=None, description="Its picture (Plex's, often four covers).")
    covers: list[str] = Field(
        default_factory=list,
        description="Without a picture of its own: up to four covers of its albums, to show.",
    )


STATION_PATH = (
    r"^/library/sections/\d+/stations/[A-Za-z0-9_-]+(/\d+/[A-Za-z0-9-]+)?$"
    r"|^/library/metadata/\d+/station/[A-Za-z0-9_-]+$"
)


class AlbumNeighbourOut(BaseModel):
    """The artist's album before or after one, by release date (for autoplay)."""

    rating_key: int
    title: str
    year: int | None


class StationOut(BaseModel):
    """A radio station Plex offers for the library (started with kind "station")."""

    title: str
    station: str = Field(description="Its key, for starting it.")
    thumb: str | None


class LyricWordOut(BaseModel):
    time_ms: int
    text: str
    end_ms: int | None = Field(default=None, description="When it ends, when the file says.")


class LyricLineOut(BaseModel):
    time_ms: int | None = Field(description="When it's sung (None: untimed lyrics).")
    text: str
    words: list[LyricWordOut] = Field(description="Each word's time, when the file has them.")


class LyricsOut(BaseModel):
    """A song's lyrics: timed by the word, by the line, plain, or none."""

    kind: Literal["word", "synced", "plain", "none"]
    lines: list[LyricLineOut]


class HubItemOut(BaseModel):
    kind: Literal["album", "artist", "track"]
    rating_key: int
    title: str
    subtitle: str | None
    thumb: str | None


class HubOut(BaseModel):
    """One of Plex's home hubs for the library (e.g. "music.recent.played")."""

    id: str = Field(description="Plex's hub identifier, without the library's number.")
    title: str
    items: list[HubItemOut]


class QueueCreate(BaseModel):
    """What to play: songs (in this order), an album, a playlist, an artist, a station, one
    of Plex's mixes, or a Plex collection."""

    kind: Literal["songs", "album", "playlist", "artist", "station", "mix", "collection"]
    rating_keys: list[int] = Field(default_factory=list, max_length=500)
    key: int | None = Field(default=None, description="The album, playlist, artist or collection.")
    station: str | None = Field(
        default=None, pattern=STATION_PATH, description="A station's key, as Plex gives it."
    )
    max_degrees: int | None = Field(
        default=None, ge=1, le=6, description="A station's degrees of separation."
    )
    mix: str | None = Field(
        default=None, pattern=MIX_PATH, max_length=500, description="A Plex mix's key."
    )
    shuffle: bool = False
    start_rating_key: int | None = Field(default=None, description="Start at this song.")


class SessionSong(BaseModel):
    rating_key: int
    title: str = Field(max_length=500)
    artist: str | None = Field(default=None, max_length=500)
    thumb: str | None = Field(default=None, max_length=1000)


class SavedStation(BaseModel):
    """One of Plekstender's stations, as it was when its session was saved: what it plays,
    what it has played (oldest first: it goes on from there) and how long it had been on."""

    id: int | None = None
    name: str = Field(max_length=60)
    spec: StationSpec
    rules: StationRules
    played: list[int] = Field(default_factory=list, max_length=500)
    elapsed_s: int = Field(default=0, ge=0)


class SavedSessionIn(BaseModel):
    """What's playing, saved for later: the queue and the place in it, and the songs from the
    playing one on (what plays if Plex no longer has the queue); a station of Plekstender's,
    to carry on."""

    label: str | None = Field(default=None, max_length=500)
    source: QueueCreate | None = None
    queue_id: int
    item_id: int
    position: float = Field(ge=0)
    songs: list[SessionSong] = Field(min_length=1, max_length=100)
    station: SavedStation | None = None


class SavedSessionOut(SavedSessionIn):
    id: int
    created_at: dt.datetime
    expires_at: dt.datetime


GameMode = Literal["track", "album", "artist"]


class GameRoundOut(BaseModel):
    playable: bool
    reason: str | None = Field(description="Why not: short-title, quiet-intro, no-file.")
    preview: PreviewOut | None = Field(description="The song to play for this round.")
    song_title: str | None = Field(default=None, description="Its title (a hint, late in a round).")


class GameSearchItem(BaseModel):
    rating_key: int
    kind: GameMode
    title: str
    subtitle: str | None = Field(description="The artist, for albums and songs.")
    thumb: str | None


class GameCheckIn(BaseModel):
    mode: GameMode
    target: int = Field(description="The item being guessed (song, album or artist).")
    guess: int
    guess_kind: GameMode | None = Field(
        default=None, description="What `guess` is, when not the mode's kind (an artist)."
    )


class GameCheckOut(BaseModel):
    correct: bool
    artist_correct: bool | None = Field(
        description="Song and album modes: whether the guess is by the right artist."
    )


class GamePlaylistIn(BaseModel):
    mode: GameMode
    target: int = Field(description="The card: its artist's most popular songs are added.")


class GamePlaylistOut(BaseModel):
    playlist: str
    added: list[str] = Field(description="Titles of the songs added.")
    already: int = Field(description="Songs that were in the playlist already.")


class GameResultIn(BaseModel):
    mode: GameMode
    correct: bool
    points: int = Field(ge=0, le=100)
    streak: int = Field(ge=0, le=100_000)


class GameStatsOut(BaseModel):
    mode: GameMode
    rounds: int
    correct: int
    points: int
    best_streak: int


class StationSource(BaseModel):
    """Where a station plays from: the whole library, the songs you've forgotten, the ones you
    haven't heard for ten years, one of your playlists, or an artist, an album or a song (and
    the DJ goes on from there)."""

    kind: Literal["library", "rediscover", "unheard", "playlist", "artist", "album", "song"] = (
        "library"
    )
    ref: int | None = Field(
        default=None, description="The playlist's id, or the artist's, album's or song's key."
    )
    name: str | None = Field(default=None, max_length=300, description="What it is, in words.")


class LeftOut(BaseModel):
    """Something a station never plays: an artist (by key) or a genre, style or mood (a tag)."""

    kind: Literal["artist", "genre", "style", "mood"]
    key: int
    name: str = Field(max_length=300)


class StationRules(BaseModel):
    """For "a real radio": what's shown of the queue, and whether you can skip or go back."""

    queue: Literal["shown", "next", "hidden"] = "shown"
    skip: bool = True
    back: bool = True


StationDj = Literal["none", "bridge", "arc", "stretch", "gemini", "freeze", "contempo", "groupie"]
# A DJ for anything that plays (an album, a playlist, tracks): Plekstender's bridge, or one of
# the Plex DJs (as Plexamp has them). The energy arc needs a station: it picks by energy.
GuestDj = Literal["bridge", "stretch", "gemini", "freeze", "contempo", "groupie"]


class StationSpec(BaseModel):
    """What a station plays (all the radio engine needs: a draft can be tried as it is)."""

    source: StationSource = Field(default_factory=StationSource)
    dj: StationDj = Field(
        default="bridge",
        description=(
            "Plekstender's: none; bridge (an expanded DJ Stretch: 1-5 tracks that lead from "
            "one to the next when they're far apart, more varied than Stretch); arc (energy "
            "builds for half an hour, then winds down). The Plex DJs (as Plexamp has them): "
            "stretch (a sonic path to the next, further afield); gemini (the closest-sounding "
            "track after each); freeze (two more like each, holding the mood); contempo (one "
            "from the same era after each); groupie (another by the same artist after each)."
        ),
    )
    left_out: list[LeftOut] = Field(default_factory=list, max_length=100)
    dials: Dials = Field(default_factory=Dials)


class RadioStationIn(StationSpec):
    name: str = Field(min_length=1, max_length=60)
    picture: int = Field(default=0, ge=0, le=100_000, description="Which picture (a seed).")
    picture_preset: int | None = Field(
        default=None,
        description="Its picture's look: a playlist image preset (None: the server's default).",
    )
    picture_colours: (
        list[Annotated[str, StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$")]] | None
    ) = Field(
        default=None,
        min_length=3,
        max_length=3,
        description="Its picture in colours of its own (the look's three, changed); None: the "
        "look's.",
    )
    rules: StationRules = Field(default_factory=StationRules)


class RadioStationOut(RadioStationIn):
    id: int
    ready_made: str | None = Field(
        default=None, description="One of the stations everyone starts with (its kind)."
    )


class RadioNextIn(BaseModel):
    """The next songs for a station: what it is, what it has played (oldest first, so the
    last is the song to go on from), and how long it has been on."""

    station: StationSpec
    history: list[int] = Field(default_factory=list, max_length=500)
    count: int = Field(default=5, ge=1, le=15)
    elapsed_s: int = Field(default=0, ge=0, description="For the energy arc.")


class StationSourceOut(BaseModel):
    """A station's tracks to pick from (the player's DJ picks), one version of each, without
    what it leaves out."""

    keys: list[int]


class GuestDjIn(BaseModel):
    """A DJ on what's playing (not a station): the track that just started (the DJ's tracks go
    right after it), the next of yours after it (for the sonic paths), and what's in the queue
    (not played again)."""

    dj: GuestDj
    after: int
    next: int | None = None
    avoid: list[int] = Field(default_factory=list, max_length=2000)


class DirectConnection(BaseModel):
    uri: str
    local: bool = Field(description="On the Plex server's own network.")


class PlexDirectOut(BaseModel):
    """What a player needs to play straight from Plex: the Plex server's addresses (on its own
    network first; not Plex's relay), and a short-lived token for that server only. The player
    tries them all and plays from the first that answers; when none does (or the token's
    missing), nothing plays: the music never comes through Plekstender."""

    connections: list[DirectConnection]
    token: str | None
    client: str = Field(
        description="The start of the player's own name in Plex (X-Plex-Client-Identifier): "
        "the player adds -{its id}, so Plex sees one player for its queue, its plays "
        "(timelines) and Plex's conversions."
    )
    machine: str = Field(
        description="The Plex server's machine identifier (for its play queues' server:// "
        "addresses)."
    )


class RadioSong(BaseModel):
    rating_key: int
    title: str
    artist: str | None
    bridge: bool = Field(default=False, description="Put in by the DJ, to lead the way.")


class RadioNextOut(BaseModel):
    songs: list[RadioSong]
    close: bool = Field(
        default=False,
        description="The bridge DJ put nothing in because the two already sound close enough "
        "(rather than finding nothing).",
    )


class MoarIn(BaseModel):
    """The song playing, and the songs already in the queue around it (not picked again)."""

    rating_key: int
    exclude: list[int] = Field(default_factory=list, max_length=500)


class MoarOut(BaseModel):
    rating_key: int
    title: str
    artist: str | None


class MoarSeenOut(BaseModel):
    count: int = Field(description="Songs MOAR! has added in the last 30 days (left out).")
    keys: list[int] = Field(default_factory=list, description="Those songs.")


class MoarAddedIn(BaseModel):
    """A song MOAR! (in the player) just added: left out for 30 days."""

    rating_key: int
