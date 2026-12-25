"""Reads and writes what follows ``/b/`` in a share link, for the loadout image and page.

A port of ``frontend/src/shareLink.ts``, which documents the grammar; the two mirror
each other like ``conflicts.py``/``conflicts.ts``, and ``tests/test_share_link.py``
mirrors ``shareLink.test.ts``. The server reads the payload only to draw ``/og/b/``
images and to title and describe ``/b/`` pages, so it keeps just the class and defindexes: the
``.p``/``.e`` slots are accepted and ignored until #43/#44 draw them.

One known divergence, not mirrored in tests: a legacy ``d`` nested deeper than
Python's recursion limit (or an integer literal past its digit limit) gives None here,
where TypeScript may return the class with no items. Either way the server has nothing
to draw.
"""

from __future__ import annotations

import base64
import binascii
import json
import re
from dataclasses import dataclass

from tf2_loadout.catalog import ALL_CLASSES, CatalogService
from tf2_loadout.conflicts import MAX_EQUIPPED
from tf2_loadout.models import Cosmetic

# [0-9], never \d: the path arrives percent-decoded, and \d matches non-ASCII digits.
ITEM = re.compile(r"([1-9][0-9]{0,9})(?:\.[a-z][0-9]{1,10})*")
MAX_SAFE_INTEGER = 2**53 - 1


@dataclass(frozen=True)
class SharedBuild:
    cls: str
    defindexes: tuple[int, ...]


def _slug(cls: str) -> str:
    return cls.lower()


def encode_build(build: SharedBuild) -> str:
    head = f"1/{_slug(build.cls)}"
    return f"{head}/{'-'.join(map(str, build.defindexes))}" if build.defindexes else head


def decode_build(payload: str) -> SharedBuild | None:
    return _decode_path(payload) if "/" in payload else _decode_legacy(payload)


def _bench(cls: str, ids: list[int]) -> SharedBuild:
    return SharedBuild(cls, tuple(dict.fromkeys(ids))[:MAX_EQUIPPED])


def _decode_path(payload: str) -> SharedBuild | None:
    parts = payload.split("/")
    if parts[0] != "1" or len(parts) > 3:
        return None
    slug = parts[1]
    cls = next((c for c in ALL_CLASSES if _slug(c) == slug), None)
    if cls is None:
        return None
    ids: list[int] = []
    for token in parts[2].split("-") if len(parts) == 3 else []:
        m = ITEM.fullmatch(token)
        if not m:
            return None
        ids.append(int(m[1]))
    return _bench(cls, ids)


def _reject_constant(name: str) -> None:
    # json.loads takes NaN/Infinity; JSON.parse rejects the whole payload.
    raise ValueError(name)


def _safe_id(n: object) -> int | None:
    """``n`` as an int when it passes ``Number.isSafeInteger(n) && n > 0``."""
    if isinstance(n, bool):
        return None
    if isinstance(n, float):
        if not n.is_integer():
            return None
    elif not isinstance(n, int):
        return None
    return int(n) if 0 < n <= MAX_SAFE_INTEGER else None


def _decode_legacy(payload: str) -> SharedBuild | None:
    try:
        raw = base64.b64decode(payload + "=" * (-len(payload) % 4), altchars=b"-_", validate=True)
        # atob yields one char per byte.
        parsed = json.loads(raw.decode("latin-1"), parse_constant=_reject_constant)
    except (ValueError, RecursionError, binascii.Error):
        return None
    if not isinstance(parsed, dict):
        return None
    cls, ids = parsed.get("c"), parsed.get("d")
    if not isinstance(cls, str) or not isinstance(ids, list) or cls not in ALL_CLASSES:
        return None
    return _bench(cls, [i for i in map(_safe_id, ids) if i is not None])


def known_ids(payload: str, catalog: CatalogService) -> SharedBuild | None:
    """A share payload with the ids the catalog doesn't know dropped: what the link
    opens as, so what a preview card may link back to."""
    build = decode_build(payload)
    if build is None:
        return None
    return SharedBuild(build.cls, tuple(d for d in build.defindexes if catalog.get(d)))


def drawable(
    build: SharedBuild, catalog: CatalogService
) -> tuple[SharedBuild, list[Cosmetic]] | None:
    """The items of a known build its class can wear, or None when nothing is left to
    draw. The tray keeps its items across a class switch, so a link can name a Pyro
    with a Spy hat; a picture headed with the class leaves those out rather than
    mislabel them. The build is rebuilt from the kept items, so a dropped id never
    reaches an image URL or the image cache key."""
    kept = [
        c
        for d in build.defindexes
        if (c := catalog.get(d)) is not None and build.cls in c.used_by_classes
    ]
    if not kept:
        return None
    return SharedBuild(build.cls, tuple(c.defindex for c in kept)), kept
