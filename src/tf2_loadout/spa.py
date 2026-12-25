"""Serve the built frontend, falling back to ``index.html`` for the app's own routes.

The API and the SPA share one path namespace (no ``/api`` prefix), so the fallback is an
explicit route table rather than a catch-all: a typo'd API path such as ``/cosmetic``
must keep its JSON 404 instead of turning into a 200 HTML page. It lives in a
``StaticFiles`` subclass rather than a ``/{cls}`` path-param route because such a route
would shadow every root static file (``/favicon.svg``, ``/robots.txt``).

The table mirrors ``frontend/src/routes.ts`` the way ``conflicts.py`` mirrors
``conflicts.ts``: change a route in one place and the other side's tests should fail.
"""

from __future__ import annotations

import hashlib
import html
import os
import re
import stat
from collections.abc import Callable, Mapping
from pathlib import Path

import anyio
from starlette.datastructures import Headers
from starlette.exceptions import HTTPException
from starlette.responses import FileResponse, Response
from starlette.staticfiles import NotModifiedResponse, StaticFiles
from starlette.types import Scope

from tf2_loadout.catalog import ALL_CLASSES

# Mirrors classSlug in frontend/src/routes.ts: lowercase only, one canonical spelling.
CLASS_PATHS: frozenset[str] = frozenset(f"/{c.lower()}" for c in ALL_CLASSES)
# Digits spelled [0-9], never \d: Python's str \d matches any Unicode decimal digit, the
# ASGI path arrives percent-decoded, and int("1٢") == 12. routes.ts uses the same literal.
ITEM_PATH = re.compile(r"/item/([1-9][0-9]{0,9})(?:-[^/]*)?")
# shareLink.ts owns the share-link grammar, which contains "/" and ".". The route is any
# non-empty payload; share_link.py reads it only to name the loadout image (page_meta).
BUILD_PREFIX = "/b/"

# Vite content-hashes everything under assets/, so a changed file is a new URL.
IMMUTABLE = "public, max-age=31536000, immutable"
# index.html names the current hashes, so it must revalidate (ETag) on every load.
REVALIDATE = "no-cache"


def spa_status(path: str, known_item: Callable[[int], bool]) -> int | None:
    """The status to serve ``index.html`` with for ``path``, or None if it isn't a route.

    An item route whose defindex isn't in the catalog still gets the page (it renders
    its own note) but with a 404, so crawlers don't index a dead item.
    """
    if path in CLASS_PATHS:
        return 200
    if m := ITEM_PATH.fullmatch(path):
        return 200 if known_item(int(m[1])) else 404
    if path.startswith(BUILD_PREFIX) and len(path) > len(BUILD_PREFIX):
        return 200
    return None


def set_meta(page: str, values: Mapping[str, str]) -> str:
    """``page`` with the ``content`` of each named ``<meta property|name>`` replaced.

    A name the page doesn't have is left alone. The replacement is a function, not a
    template, so a backslash in a value (item names are Valve's text) stays literal.
    """
    for key, value in values.items():
        pattern = re.compile(
            r'(<meta\s+(?:property|name)="' + re.escape(key) + r'"\s+content=")[^"]*(")'
        )
        escaped = html.escape(value, quote=True)
        page = pattern.sub(lambda m: m[1] + escaped + m[2], page, count=1)
    return page


def cache_control(relative_path: str) -> str | None:
    """Cache-Control for a file under the dist root; None leaves ETag revalidation."""
    if relative_path == "index.html":
        return REVALIDATE
    if relative_path.startswith("assets/"):
        return IMMUTABLE
    return None


class SpaFiles(StaticFiles):
    def __init__(
        self,
        directory: Path,
        known_item: Callable[[int], bool],
        page_meta: Callable[[str], Mapping[str, str] | None] | None = None,
    ) -> None:
        super().__init__(directory=directory, html=True)
        self.known_item = known_item
        # Meta tags to rewrite in index.html for a route path, or None for the page as
        # built (served byte for byte, with the file's own ETag).
        self.page_meta = page_meta
        self._root = os.path.realpath(directory)

    async def get_response(self, path: str, scope: Scope) -> Response:
        try:
            return await super().get_response(path, scope)
        except HTTPException as exc:
            status = spa_status(scope["path"], self.known_item)
            if exc.status_code != 404 or status is None:
                raise
            full_path, stat_result = await anyio.to_thread.run_sync(
                self.lookup_path, "index.html"
            )
            if stat_result is None or not stat.S_ISREG(stat_result.st_mode):
                raise
            values = self.page_meta(scope["path"]) if self.page_meta else None
            if values:
                return await self._page_with_meta(full_path, values, scope, status)
            return self.file_response(full_path, stat_result, scope, status_code=status)

    async def _page_with_meta(
        self, full_path: str, values: Mapping[str, str], scope: Scope, status: int
    ) -> Response:
        page = await anyio.Path(full_path).read_text(encoding="utf-8")
        body = set_meta(page, values).encode("utf-8")
        headers = {
            "cache-control": REVALIDATE,
            "etag": f'"{hashlib.sha256(body).hexdigest()[:32]}"',
        }
        response = Response(body, status_code=status, media_type="text/html", headers=headers)
        if status == 200 and self.is_not_modified(response.headers, Headers(scope=scope)):
            return NotModifiedResponse(response.headers)
        return response

    def file_response(
        self,
        full_path: str | os.PathLike[str],
        stat_result: os.stat_result,
        scope: Scope,
        status_code: int = 200,
    ) -> Response:
        # The parent's body, with Cache-Control set before the not-modified check so a
        # 304 carries it too.
        relative = Path(os.path.relpath(full_path, self._root)).as_posix()
        policy = cache_control(relative)
        headers = {"cache-control": policy} if policy else None
        response = FileResponse(
            full_path, status_code=status_code, stat_result=stat_result, headers=headers
        )
        if status_code == 200 and self.is_not_modified(response.headers, Headers(scope=scope)):
            return NotModifiedResponse(response.headers)
        return response
