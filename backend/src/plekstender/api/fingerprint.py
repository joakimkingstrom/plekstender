"""The API's fingerprint: a short hash of its OpenAPI schema, without the schema's `info` (its
version changes with every release, the API mostly doesn't).

The desktop app carries its own copy of Play, built with the fingerprint of the API it was
built against (`frontend/public/api-version.json`, written by `npm run gen:api`). It uses that
copy only while the server's fingerprint (in `/api/health`) is the same; otherwise it shows the
server's own Play. The same function makes both, so they agree.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

from fastapi import FastAPI


def fingerprint(schema: dict[str, Any]) -> str:
    """The fingerprint of an OpenAPI schema."""
    rest = {k: v for k, v in schema.items() if k != "info"}
    text = json.dumps(rest, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def api_fingerprint(app: FastAPI) -> str:
    """The running app's fingerprint (FastAPI keeps the schema once it's made, and so does this)."""
    kept: str | None = getattr(app.state, "api_fingerprint", None)
    if kept is None:
        kept = fingerprint(app.openapi())
        app.state.api_fingerprint = kept
    return kept
