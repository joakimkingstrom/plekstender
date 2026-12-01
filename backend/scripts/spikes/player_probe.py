"""Phase 0 spike for the Plex client (Play mode): what does this Plex server give a player?

Read-only by default. Answers (the numbers are the plan's spikes, private/plan-2026-11-30.md):
  1. Streaming: which file types the library has and which a browser plays as they are; what
     Plex decides (direct play or transcode, to what) for each, at the original quality and
     at 320 kbps. (--stream) Whether a part's file can be read in ranges (seeking).
  2. Radios: which stations Plex offers on the library's hubs. (--queue) Starts a play queue
     from the first library station and reports its shape (fields, how many items, where
     the DJ shows up). Plex removes unused play queues on its own.
  3. (--timeline) Whether timeline updates from a player make Plex count a play. Adds one
     play to one track: see the warning below.
  4. Sweet fades: which loudness and fade fields the audio streams have (Plex's sonic
     analysis adds them), and whether the "levels" endpoint (the waveform) answers.
  5. Signal path: the decision codes Plex gives (the browser's side is browser_check.html).
  6. Lyrics: how many tracks have lyrics, and how many of those are synced.

Only counts, field names, codes and numbers are printed, never titles or names.

Usage (from backend/):
  PLEX_URL=http://192.168.1.10:32400 PLEX_TOKEN=xxxx uv run python scripts/spikes/player_probe.py
  ... player_probe.py --section 3 --sample 300 --json player-report.json
  ... player_probe.py --stream --queue --json player-report.json
  ... player_probe.py --timeline --json timeline-report.json   (adds up to two plays to one track)

Spike 2 also needs what Plexamp itself sends when it starts a radio with a DJ; that can't be
asked of the server. See "Capturing Plexamp" at the end of this file.

The token is read from the environment and never printed.
"""

from __future__ import annotations

import argparse
import contextlib
import json
import os
import sys
import time
from collections import Counter
from typing import Any

import httpx

# What a browser plays as it is (Chrome, Firefox and Safari all do these; the browser check
# page says exactly what yours do). Everything else Plex has to transcode for a browser.
BROWSER_NATIVE = {"mp3", "flac", "aac", "opus", "vorbis", "pcm", "wav"}
# Fields on an audio stream that a fade or level matching could use.
FADE_FIELDS = [
    "loudness",
    "gain",
    "albumGain",
    "peak",
    "albumPeak",
    "lra",
    "albumRange",
    "startRamp",
    "endRamp",
]
BATCH = 50
CLIENT = "plekstender-player-spike"


class Plex:
    def __init__(self, url: str, token: str) -> None:
        self.http = httpx.Client(
            base_url=url.rstrip("/"),
            headers={
                "X-Plex-Token": token,
                "Accept": "application/json",
                "X-Plex-Product": "Plekstender spike",
                "X-Plex-Client-Identifier": CLIENT,
                # Asked as a browser would be, so the decisions are a browser's.
                "X-Plex-Platform": "Chrome",
                "X-Plex-Device": "Browser",
            },
            timeout=30,
        )

    def get(self, path: str, **params: Any) -> dict[str, Any]:
        resp = self.http.get(path, params=params)
        resp.raise_for_status()
        return resp.json().get("MediaContainer", {})

    def post(self, path: str, **params: Any) -> dict[str, Any]:
        resp = self.http.post(path, params=params)
        resp.raise_for_status()
        return resp.json().get("MediaContainer", {})


def sample_tracks(plex: Plex, section: str, size: int) -> list[dict[str, Any]]:
    """A random sample of tracks, with their media, parts and streams."""
    listed = plex.get(
        f"/library/sections/{section}/all",
        type=10,
        sort="random",
        **{"X-Plex-Container-Start": 0, "X-Plex-Container-Size": size},
    ).get("Metadata", [])
    keys = [str(t["ratingKey"]) for t in listed]
    out: list[dict[str, Any]] = []
    for i in range(0, len(keys), BATCH):
        out += plex.get(f"/library/metadata/{','.join(keys[i : i + BATCH])}").get("Metadata", [])
    return out


def audio_stream(track: dict[str, Any]) -> dict[str, Any] | None:
    for media in track.get("Media", []):
        for part in media.get("Part", []):
            for stream in part.get("Stream", []):
                if stream.get("streamType") == 2:
                    return stream
    return None


def lyric_streams(track: dict[str, Any]) -> list[dict[str, Any]]:
    return [
        s
        for media in track.get("Media", [])
        for part in media.get("Part", [])
        for s in part.get("Stream", [])
        if s.get("streamType") == 4
    ]


def spread(values: list[float]) -> str:
    if not values:
        return "none"
    values = sorted(values)
    pick = lambda q: round(values[min(len(values) - 1, int(q * len(values)))], 2)  # noqa: E731
    return f"min {pick(0)}, median {pick(0.5)}, max {pick(0.999)} (n={len(values)})"


def files_probe(tracks: list[dict[str, Any]]) -> dict[str, Any]:
    """Spike 1: the library's files, and which play in a browser as they are."""
    kinds: Counter[str] = Counter()
    rates: Counter[str] = Counter()
    for t in tracks:
        media = (t.get("Media") or [{}])[0]
        codec = (media.get("audioCodec") or "?").lower()
        kinds[f"{media.get('container', '?')}/{codec}"] += 1
        stream = audio_stream(t) or {}
        rates[f"{stream.get('samplingRate', '?')} Hz/{stream.get('bitDepth', '?')} bit"] += 1
    native = sum(n for k, n in kinds.items() if k.split("/")[1] in BROWSER_NATIVE)
    print("1. Files (container/codec):")
    for k, n in kinds.most_common():
        plays = "plays in a browser" if k.split("/")[1] in BROWSER_NATIVE else "needs transcoding"
        print(f"     {k:<16} {n:>5}  {plays}")
    print(f"   Plays as it is in a browser: {native}/{len(tracks)}")
    print(f"   Sample rate/bit depth: {dict(rates.most_common(8))}\n")
    return {"kinds": dict(kinds), "browser_native": native, "of": len(tracks), "rates": dict(rates)}


def decision_probe(plex: Plex, tracks: list[dict[str, Any]]) -> dict[str, Any]:
    """Spikes 1 and 5: what Plex decides for a browser, one track per kind of file."""
    one_each: dict[str, dict[str, Any]] = {}
    for t in tracks:
        media = (t.get("Media") or [{}])[0]
        one_each.setdefault(
            f"{media.get('container', '?')}/{(media.get('audioCodec') or '?').lower()}", t
        )
    out: dict[str, Any] = {}
    print("1/5. What Plex decides for a browser (original, then 320 kbps):")
    for kind, t in one_each.items():
        out[kind] = {}
        for label, params in (
            ("original", {"directPlay": 1, "directStream": 1}),
            ("320", {"directPlay": 0, "directStream": 1, "musicBitrate": 320}),
        ):
            try:
                resp = plex.http.get(
                    "/music/:/transcode/universal/decision",
                    params={
                        "path": f"/library/metadata/{t['ratingKey']}",
                        "mediaIndex": 0,
                        "partIndex": 0,
                        "protocol": "http",
                        "hasMDE": 1,
                        "session": f"{CLIENT}-{t['ratingKey']}-{label}",
                        **params,
                    },
                )
                resp.raise_for_status()
                c = resp.json().get("MediaContainer", {})
            except httpx.HTTPError as e:
                out[kind][label] = {"error": type(e).__name__}
                continue
            streams = [
                {k: s.get(k) for k in ("codec", "bitrate", "samplingRate", "decision", "location")}
                for m in c.get("Metadata", [{}])[0].get("Media", [])
                for p in m.get("Part", [])
                for s in p.get("Stream", [])
                if s.get("streamType") == 2
            ]
            out[kind][label] = {
                "general": f"{c.get('generalDecisionCode')} {c.get('generalDecisionText')}",
                "direct_play": (
                    f"{c.get('directPlayDecisionCode')} {c.get('directPlayDecisionText')}"
                ),
                "transcode": f"{c.get('transcodeDecisionCode')} {c.get('transcodeDecisionText')}",
                "audio": streams,
            }
            print(f"     {kind:<16} {label:<9} {out[kind][label]['general']} · {streams}")
    print()
    return out


def range_probe(plex: Plex, tracks: list[dict[str, Any]]) -> dict[str, Any]:
    """Spike 1: can a part be read in ranges (what seeking needs)?"""
    part = next(
        (p for t in tracks for m in t.get("Media", []) for p in m.get("Part", []) if p.get("key")),
        None,
    )
    if not part:
        return {"error": "no part"}
    out = {}
    middle = int(part.get("size", 2_000_000)) // 2
    for label, rng in (
        ("start", "bytes=0-1023"),
        (
            "middle",
            f"bytes={middle}-{middle + 1023}",
        ),
    ):
        # (Asked for as a file: with the client's Accept: application/json, Plex answers 503.)
        # (As another client: the 320 kbps decision asked for above stops this one direct-
        # playing the file: "session lacking permission to direct play part".)
        resp = plex.http.get(
            part["key"],
            headers={"Range": rng, "Accept": "*/*", "X-Plex-Client-Identifier": f"{CLIENT}-ranges"},
        )
        out[label] = {
            "status": resp.status_code,
            "content_range": resp.headers.get("Content-Range"),
            "accept_ranges": resp.headers.get("Accept-Ranges"),
            "bytes": len(resp.content),
        }
    print(f"1. Reading a file in ranges: {out}\n")
    return out


def fades_probe(plex: Plex, tracks: list[dict[str, Any]]) -> dict[str, Any]:
    """Spike 4: what there is for fades and level matching."""
    streams = [s for t in tracks if (s := audio_stream(t))]
    present = {f: sum(1 for s in streams if f in s) for f in FADE_FIELDS}
    others = Counter(
        k
        for s in streams
        for k in s
        if any(w in k.lower() for w in ("ramp", "loud", "gain", "peak", "fade"))
        and k not in FADE_FIELDS
    )
    values = {
        f: spread(
            [
                float(s[f])
                for s in streams
                if isinstance(s.get(f), (int, float))
                or str(s.get(f, "")).replace(".", "", 1).lstrip("-").isdigit()
            ]
        )
        for f in FADE_FIELDS
        if present[f]
    }
    ramps = [
        s.get("startRamp") or s.get("endRamp")
        for s in streams
        if s.get("startRamp") or s.get("endRamp")
    ]
    print(f"4. Fade fields on audio streams ({len(streams)} tracks): {present}")
    if others:
        print(f"   Other fields that sound like levels: {dict(others)}")
    for f, v in values.items():
        print(f"   {f}: {v}")
    if ramps:
        print(f"   What a ramp looks like (first one, shape only): {str(ramps[0])[:160]}")
    levels: dict[str, Any] = {}
    first = next((s for s in streams if s.get("id")), None)
    if first:
        resp = plex.http.get(f"/library/streams/{first['id']}/levels", params={"subsample": 128})
        levels = {"status": resp.status_code}
        if resp.status_code == 200:
            body = resp.json().get("MediaContainer", {})
            points = body.get("Level", [])
            levels |= {
                "points": len(points),
                "fields": sorted({k for p in points for k in p})[:10],
                "container": sorted(k for k in body if k != "Level"),
            }
        print(f"   Levels endpoint (the waveform): {levels}")
    print()
    return {
        "present": present,
        "of": len(streams),
        "other_fields": dict(others),
        "values": values,
        "levels": levels,
    }


def lyrics_probe(tracks: list[dict[str, Any]]) -> dict[str, Any]:
    """Spike 6: lyrics coverage, and how many are synced."""
    kinds: Counter[str] = Counter()
    with_any = 0
    for t in tracks:
        found = lyric_streams(t)
        if found:
            with_any += 1
        for s in found:
            synced = " (synced)" if s.get("codec") == "lrc" or s.get("timed") else ""
            kinds[f"{s.get('codec', '?')}{synced}"] += 1
    print(f"6. Lyrics: {with_any}/{len(tracks)} tracks have some; by kind: {dict(kinds)}\n")
    return {"with_lyrics": with_any, "of": len(tracks), "kinds": dict(kinds)}


def stations_probe(plex: Plex, section: str, start_queue: bool) -> dict[str, Any]:
    """Spike 2: the stations Plex offers, and (--queue) the shape of a play queue from one."""
    # The station hubs only come when asked for (as Plex Web and Plexamp ask).
    hubs = plex.get(
        f"/hubs/sections/{section}", count=12, includeStations=1, includeStationDirectories=1
    ).get("Hub", [])
    stations = []
    for h in hubs:
        for item in h.get("Metadata", []) + h.get("Directory", []):
            key = str(item.get("key", ""))
            if "station" in key or item.get("type") == "station":
                stations.append(
                    {
                        "hub": h.get("hubIdentifier"),
                        "key": key,
                        "title": item.get("title"),
                        "type": item.get("type"),
                    }
                )
    print(f"2. Station hubs: {sorted({s['hub'] for s in stations})}")
    # Library stations have generic names (Library Radio, Deep Cuts…): these are printed.
    for s in stations[:12]:
        print(f"     {s['hub']}: {s['title']!r} {s['key']}")
    out: dict[str, Any] = {
        "hubs": [h.get("hubIdentifier") for h in hubs],
        "stations": stations[:30],
    }
    if start_queue and stations:
        machine = plex.get("/").get("machineIdentifier")
        # As Plexamp starts library radio (seen in the server's log).
        uri = (
            f"server://{machine}/com.plexapp.plugins.library{stations[0]['key']}"
            "?includeSharedContent=1&maxDegreesOfSeparation=2"
        )
        try:
            q = plex.post("/playQueues", type="audio", uri=uri, includeLoudnessRamps=1)
        except httpx.HTTPError as e:
            out["queue"] = {"error": type(e).__name__}
        else:
            items = q.get("Metadata", [])
            out["queue"] = {
                "container_fields": sorted(k for k in q if k != "Metadata"),
                "items": len(items),
                "total": q.get("playQueueTotalCount"),
                "item_fields": sorted({k for i in items for k in i}),
                "source": q.get("playQueueSourceURI"),
            }
            out["ramps"] = ramps_probe(plex, q)
            out["dj_path"] = path_probe(plex, section, items)
        print(f"   Play queue from the first station: {out['queue']}")
        print(f"   Loudness ramps in it: {out.get('ramps')}")
        print(f"   The DJ's path between its first two songs: {out.get('dj_path')}")
    print()
    return out


def ramps_probe(plex: Plex, q: dict[str, Any]) -> dict[str, Any]:
    """Spike 4 again: the fade ramps, asked for as Plexamp asks (includeLoudnessRamps=1)."""
    qid = q.get("playQueueID")
    try:
        w = plex.get(f"/playQueues/{qid}", window=30, includeLoudnessRamps=1)
    except httpx.HTTPError as e:
        return {"error": type(e).__name__}
    streams = [s for t in w.get("Metadata", []) if (s := audio_stream(t))]
    with_ramps = [s for s in streams if s.get("startRamp") or s.get("endRamp")]
    sample = with_ramps[0] if with_ramps else {}
    return {
        "tracks": len(streams),
        "startRamp": sum(1 for s in streams if s.get("startRamp")),
        "endRamp": sum(1 for s in streams if s.get("endRamp")),
        # The ramps' format (numbers only: levels and times).
        "sample": {k: sample.get(k) for k in ("startRamp", "endRamp") if sample.get(k)},
    }


def path_probe(plex: Plex, section: str, items: list[dict[str, Any]]) -> dict[str, Any]:
    """Spike 2: Plexamp's DJ asks the server for a path between two songs (computePath) and puts
    it into the queue after the playing one. Asked here between the queue's first two songs."""
    if len(items) < 2:
        return {"error": "fewer than two songs"}
    a, b = items[0].get("ratingKey"), items[1].get("ratingKey")
    try:
        r = plex.get(
            f"/library/sections/{section}/computePath",
            startID=a,
            endID=b,
            excludeElements="Media,Genre,Mood,Style",
        )
    except httpx.HTTPError as e:
        return {"error": type(e).__name__}
    path = r.get("Metadata", [])
    return {
        "songs": len(path),
        "keys_in_order": [str(m.get("ratingKey")) for m in path][:12],
        "ends_given": [str(a), str(b)],
        "fields": sorted({k for m in path for k in m})[:40],
    }


def history_count(plex: Plex, key: str) -> int:
    data = plex.get("/status/sessions/history/all", metadataItemID=key)
    return int(data.get("size", len(data.get("Metadata", []))))


def counts(plex: Plex, key: str) -> dict[str, int]:
    meta = plex.get(f"/library/metadata/{key}").get("Metadata", [{}])[0]
    return {"views": int(meta.get("viewCount", 0)), "history": history_count(plex, key)}


def timeline_probe(plex: Plex, tracks: list[dict[str, Any]]) -> dict[str, Any]:
    """Spike 3: what makes Plex count a play (its play count, and an entry in its history)?

    A. Timelines alone (the first run: not counted).
    B. A session as a player makes one: the file read (as the browser would stream it) while
       timelines say playing, then stopped near the end, all under one session id.
    C. If B isn't counted: a scrobble (/:/scrobble, "mark as played").
    Each one that counts adds a play to the track, so at most two are added."""
    t = next((x for x in tracks if int(x.get("duration", 0)) > 60_000), tracks[0])
    key = str(t["ratingKey"])
    duration = int(t.get("duration", 200_000))
    part = next((p for m in t.get("Media", []) for p in m.get("Part", []) if p.get("key")), None)
    session = f"{CLIENT}-{int(time.time())}"
    common = {"ratingKey": key, "key": f"/library/metadata/{key}", "duration": duration}
    out: dict[str, Any] = {"before": counts(plex, key)}

    # B: the session
    codes, seen = [], False
    headers = {"X-Plex-Session-Identifier": session}
    stream = (
        plex.http.stream("GET", part["key"], headers={**headers, "Accept": "*/*"})
        if part
        else contextlib.nullcontext()
    )
    with stream as resp:
        if part:
            next(resp.iter_bytes(65536), None)  # (reading has begun: the stream is open)
        for state, at in (
            ("playing", 0),
            ("playing", duration // 2),
            ("playing", int(duration * 0.93)),
            ("stopped", int(duration * 0.97)),
        ):
            r = plex.http.get(
                "/:/timeline", params={**common, "state": state, "time": at}, headers=headers
            )
            codes.append(r.status_code)
            if state == "playing" and not seen:
                sessions = plex.get("/status/sessions").get("Metadata", [])
                seen = any(str(m.get("ratingKey")) == key for m in sessions)
            time.sleep(1)
    time.sleep(4)
    out["session"] = {"statuses": codes, "streamed": bool(part), "in_now_playing": seen}
    out["after_session"] = counts(plex, key)
    counted = out["after_session"]["views"] > out["before"]["views"]
    out["session"]["counted"] = counted
    out["session"]["in_history"] = out["after_session"]["history"] > out["before"]["history"]

    # C: a scrobble, only if the session wasn't counted
    if not counted:
        r = plex.http.get(
            "/:/scrobble", params={"key": key, "identifier": "com.plexapp.plugins.library"}
        )
        time.sleep(2)
        out["after_scrobble"] = counts(plex, key)
        out["scrobble"] = {
            "status": r.status_code,
            "counted": out["after_scrobble"]["views"] > out["after_session"]["views"],
            "in_history": out["after_scrobble"]["history"] > out["after_session"]["history"],
        }
    print(f"3. Counting a play: {out}\n")
    return out


def write_report(report: dict[str, Any], path: str | None) -> int:
    if path:
        with open(path, "w") as f:
            json.dump(report, f, indent=2, default=str)
        print(f"Report written to {path}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--section", help="music library section key (default: first)")
    parser.add_argument("--sample", type=int, default=200, help="tracks to sample (default 200)")
    parser.add_argument("--json", help="also write the report to this file")
    parser.add_argument("--stream", action="store_true", help="read two 1 KB ranges of one file")
    parser.add_argument(
        "--queue", action="store_true", help="start a play queue from the first library station"
    )
    parser.add_argument(
        "--timeline",
        action="store_true",
        help="send a player's timeline for one track (adds a play)",
    )
    args = parser.parse_args()

    url, token = os.environ.get("PLEX_URL"), os.environ.get("PLEX_TOKEN")
    if not url or not token:
        print("Set PLEX_URL and PLEX_TOKEN", file=sys.stderr)
        return 2
    plex = Plex(url, token)
    root = plex.get("/")
    report: dict[str, Any] = {
        "server": {k: root.get(k) for k in ("version", "myPlexSubscription", "transcoderAudio")}
    }
    print(f"Server version {root.get('version')}, Plex Pass: {root.get('myPlexSubscription')}")
    sections = [
        d for d in plex.get("/library/sections").get("Directory", []) if d["type"] == "artist"
    ]
    if not sections:
        print("No music libraries found.")
        return 1
    section = args.section or sections[0]["key"]
    print(f"Music libraries: {[s['key'] for s in sections]}; using {section}\n")

    tracks = sample_tracks(plex, section, args.sample)
    if not tracks:
        print("No tracks.")
        return 1
    if args.timeline:
        print("Warning: this can add up to two plays to one track in your library.")
        report["timeline"] = timeline_probe(plex, tracks)
        return write_report(report, args.json)
    report["files"] = files_probe(tracks)
    report["decisions"] = decision_probe(plex, tracks)
    if args.stream:
        report["ranges"] = range_probe(plex, tracks)
    report["fades"] = fades_probe(plex, tracks)
    report["lyrics"] = lyrics_probe(tracks)
    report["stations"] = stations_probe(plex, section, args.queue)
    return write_report(report, args.json)


if __name__ == "__main__":
    sys.exit(main())


# Capturing Plexamp (spike 2: how radios and the DJs are asked for)
#
# The DJs (Stretch, Gemini, …) are chosen in Plexamp, and what it sends isn't documented.
# The simplest way to see it is the server's own log:
#   1. Plex Web → Settings → (your server) → Troubleshooting → turn on "Enable Plex Media
#      Server debug logging" (and "verbose" for a few minutes only: it's very chatty).
#   2. In Plexamp, start: library radio with DJ Stretch; an artist radio; a playlist on
#      shuffle; and skip a couple of tracks in each.
#   3. Download the logs (Settings → Troubleshooting → Download logs) and turn verbose off.
#   4. The requests are the lines with "Request: [" and "/playQueues" or "/stations" or
#      "dj" in them. Send me those lines (they carry your token as X-Plex-Token=…:
#      replace it with xxx first; titles in them are fine to leave or blank out).
