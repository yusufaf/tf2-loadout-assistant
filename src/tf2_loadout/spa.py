"""Serve the built frontend, falling back to ``index.html`` for the app's own routes.

The API and the SPA share one path namespace (no ``/api`` prefix), so the fallback is an
explicit route table rather than a catch-all: a typo'd API path such as ``/cosmetic``
must keep its JSON 404 instead of turning into a 200 HTML page. It lives in a
``StaticFiles`` subclass rather than a ``/{cls}`` path-param route because such a route
would shadow every root static file (``/favicon.svg``, ``/robots.txt``).

The table mirrors ``frontend/src/routes.ts`` the way ``conflicts.py`` mirrors
``conflicts.ts``: change a route in one place and the other side's tests should fail.

With a ``page`` callback (``pages.py``), a route's ``index.html`` is rewritten per path
with its own title, description, canonical URL, JSON-LD and a small block inside
``#root`` that React's first commit clears, for crawlers and link unfurlers that don't
run JavaScript.
"""

from __future__ import annotations

import hashlib
import html
import json
import os
import re
import stat
import unicodedata
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path

import anyio
from starlette.datastructures import Headers
from starlette.exceptions import HTTPException
from starlette.responses import FileResponse, Response
from starlette.staticfiles import NotModifiedResponse, StaticFiles
from starlette.types import Scope

from tf2_loadout.catalog import ALL_CLASSES
from tf2_loadout.models import Cosmetic

SITE_NAME = "TF2 Loadout Assistant"


def class_path(cls: str) -> str:
    # Mirrors classSlug in frontend/src/routes.ts: lowercase only, one canonical spelling.
    return f"/{cls.lower()}"


CLASS_PATHS: frozenset[str] = frozenset(class_path(c) for c in ALL_CLASSES)
# StaticFiles serves both straight from disk, so the fallback never sees them.
HOME_PATHS: frozenset[str] = frozenset({"/", "/index.html"})
# Digits spelled [0-9], never \d: Python's str \d matches any Unicode decimal digit, the
# ASGI path arrives percent-decoded, and int("1٢") == 12. routes.ts uses the same literal.
ITEM_PATH = re.compile(r"/item/([1-9][0-9]{0,9})(?:-[^/]*)?")
REGIONS_PATH = "/regions"
# One spelling per region, as region_slug writes it: lowercase, hyphens for underscores.
REGION_PATH = re.compile(r"/region/([a-z0-9]+(?:-[a-z0-9]+)*)")
# shareLink.ts owns the share-link grammar, which contains "/" and ".". The route is any
# non-empty payload; share_link.py reads it to title the page and name its image.
BUILD_PREFIX = "/b/"

# Vite content-hashes everything under assets/, so a changed file is a new URL.
IMMUTABLE = "public, max-age=31536000, immutable"
# index.html names the current hashes, so it must revalidate (ETag) on every load.
REVALIDATE = "no-cache"


def item_slug(defindex: int, name: str) -> str:
    """Mirrors itemSlug in frontend/src/routes.ts: ``30085-the-macho-mann``."""
    s = unicodedata.normalize("NFKD", name)
    s = "".join(ch for ch in s if not unicodedata.category(ch).startswith("M")).lower()
    s = re.sub(r"['\u2019]", "", s)
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return f"{defindex}-{s}" if s else str(defindex)


def item_path(c: Cosmetic) -> str:
    return f"/item/{item_slug(c.defindex, c.name)}"


def region_path(slug: str) -> str:
    return f"/region/{slug}"


def spa_status(
    path: str, known_item: Callable[[int], bool], known_region: Callable[[str], bool]
) -> int | None:
    """The status to serve ``index.html`` with for ``path``, or None if it isn't a route.

    An item or region route the catalog doesn't have still gets the page (it renders
    its own note) but with a 404, so crawlers don't index a dead one.
    """
    if path in ("/", REGIONS_PATH) or path in CLASS_PATHS:
        return 200
    if m := REGION_PATH.fullmatch(path):
        return 200 if known_region(m[1]) else 404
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


@dataclass(frozen=True)
class Page:
    """What one route's ``index.html`` says. A None field keeps the built copy."""

    url: str  # canonical and og:url
    image: str  # og:image and twitter:image
    title: str | None = None  # <title>, og:title, twitter:title
    description: str | None = None  # description, og:description, twitter:description
    image_alt: str | None = None  # og:image:alt, twitter:image:alt
    json_ld: tuple[Mapping[str, object], ...] = ()
    # Trusted HTML for inside #root: pages.py builds it with every value escaped.
    body: str = ""
    robots: str | None = None


def json_ld_script(data: Mapping[str, object]) -> str:
    """``data`` as a JSON-LD block. ``<``, ``>`` and ``&`` are escaped as JSON ``\\u``
    sequences: an item name is Valve's text, and a literal ``</script>`` in it would
    otherwise end the element and let the rest run as markup."""
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    text = text.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    return f'<script type="application/ld+json">{text}</script>'


_TITLE = re.compile(r"<title>[^<]*</title>")
_CANONICAL = re.compile(r'(<link\s+rel="canonical"\s+href=")[^"]*(")')
_ROOT = '<div id="root"></div>'


def render_page(template: str, page: Page) -> str:
    """``template`` (the built ``index.html``) rewritten for ``page``.

    A marker the template doesn't have is left alone, like ``set_meta``. Every insert is
    a function replacement or ``str.replace``, never a ``re.sub`` template, so a
    backslash in an item name or JSON-LD's ``\\u003c`` stays literal.
    """
    values = {"og:url": page.url, "og:image": page.image, "twitter:image": page.image}
    if page.title is not None:
        values |= {"og:title": page.title, "twitter:title": page.title}
    if page.description is not None:
        values |= {
            "description": page.description,
            "og:description": page.description,
            "twitter:description": page.description,
        }
    if page.image_alt is not None:
        values |= {"og:image:alt": page.image_alt, "twitter:image:alt": page.image_alt}
    out = set_meta(template, values)
    if page.title is not None:
        title = f"<title>{html.escape(page.title, quote=False)}</title>"
        out = _TITLE.sub(lambda _: title, out, count=1)
    url = html.escape(page.url, quote=True)
    out = _CANONICAL.sub(lambda m: m[1] + url + m[2], out, count=1)
    head = ""
    if page.robots is not None:
        head += f'<meta name="robots" content="{html.escape(page.robots, quote=True)}" />'
    head += "".join(json_ld_script(d) for d in page.json_ld)
    if head:
        out = out.replace("</head>", head + "</head>", 1)
    if page.body:
        out = out.replace(_ROOT, f'<div id="root">{page.body}</div>', 1)
    return out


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
        known_region: Callable[[str], bool],
        page: Callable[[str], Page | None] | None = None,
    ) -> None:
        super().__init__(directory=directory, html=True)
        self.known_item = known_item
        self.known_region = known_region
        # What to render index.html with for a route path, or None for the page as
        # built (served byte for byte, with the file's own ETag).
        self.page = page
        self._root = os.path.realpath(directory)

    async def get_response(self, path: str, scope: Scope) -> Response:
        if (
            self.page is not None
            and scope["path"] in HOME_PATHS
            and scope["method"] in ("GET", "HEAD")
            and (home := self.page("/")) is not None
        ):
            index = await self._index()
            if index is not None:
                return await self._rendered(index[0], home, scope, 200)
        try:
            return await super().get_response(path, scope)
        except HTTPException as exc:
            status = spa_status(scope["path"], self.known_item, self.known_region)
            if exc.status_code != 404 or status is None:
                raise
            index = await self._index()
            if index is None:
                raise
            full_path, stat_result = index
            page = self.page(scope["path"]) if self.page else None
            if page is not None:
                return await self._rendered(full_path, page, scope, status)
            return self.file_response(full_path, stat_result, scope, status_code=status)

    async def _index(self) -> tuple[str, os.stat_result] | None:
        full_path, stat_result = await anyio.to_thread.run_sync(self.lookup_path, "index.html")
        if stat_result is None or not stat.S_ISREG(stat_result.st_mode):
            return None
        return full_path, stat_result

    async def _rendered(self, full_path: str, page: Page, scope: Scope, status: int) -> Response:
        template = await anyio.Path(full_path).read_text(encoding="utf-8")
        body = render_page(template, page).encode("utf-8")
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
