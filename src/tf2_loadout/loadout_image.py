"""Draws a loadout as a 1200x630 PNG: the class, then each item's icon and name.

One picture serves two needs: the ``og:image`` of a shared ``/b/`` link, and the tray's
Download image button (r/TF2fashionadvice asks for images instead of loadout-site
links). Pillow in-process rather than a satori/edge renderer, so the image adds no Node
runtime; the card is plainer for it.

Item icons are fetched from Steam's CDN at render time, not baked into the Docker
image (the 512px icons for every cosmetic come to ~110 MB, and a render touches at
most 16). That makes Steam the slow, fallible part, so:

- each icon has its own timeout, and one that doesn't arrive leaves its cell with just
  the name: the render is then *incomplete*, isn't cached, and the next request tries
  again. A 404/410 is different: the icon is gone, and it's remembered as such so a
  dead URL can't make every loadout holding it a re-render forever.
- icon bytes are cached only once they've decoded, so a bad body is retried too.
- decoding and drawing run in one worker thread at a time (the machine has one shared
  vCPU, and the font objects are shared), and each icon is shrunk to the grid's size as
  it's decoded, so at most one full-size bitmap is alive at once.
"""

from __future__ import annotations

import asyncio
import math
from collections import OrderedDict
from collections.abc import Sequence
from dataclasses import dataclass
from functools import cache
from io import BytesIO
from pathlib import Path
from typing import Literal

import anyio
import httpx
from PIL import Image, ImageDraw, ImageFont

from tf2_loadout.models import Cosmetic
from tf2_loadout.steam_web import USER_AGENT

FONT_DIR = Path(__file__).parent / "assets" / "fonts"

# DESIGN.md's :root tokens.
PAPER = (0xE8, 0xDC, 0xC0)
PAPER_LIT = (0xFF, 0xFD, 0xF6)
INK = (0x2B, 0x26, 0x20)
GOLD_DEEP = (0xCF, 0x9B, 0x45)

WIDTH, HEIGHT = 1200, 630
BAND = 80  # header band, including its 4px rule
MARGIN = 40
GAP = 16
PAD = 10
LINE = 24
BODY_TOP = BAND + 24
BODY_BOTTOM = HEIGHT - 24
LABEL = 2 * LINE + 8  # two lines of name under the icon
ICON_MAX = 320
CELL_MIN_WIDTH = 260
NAME_SIZES = (20, 16)
BRAND = "TF2 LOADOUT ASSISTANT"

ICON_HOST = "https://media.steampowered.com/"
ICON_TIMEOUT_S = 6.0
MAX_ICON_BYTES = 2 * 1024 * 1024
MAX_ICON_SIDE = 1024  # Steam's large icons are 512x512
PNG_CACHE_SIZE = 64
ICON_CACHE_SIZE = 256


@cache
def _font(weight: int, size: int) -> ImageFont.FreeTypeFont:
    # BASIC, explicitly: raqm is present on some machines and not others, and it would
    # lay text out differently.
    return ImageFont.truetype(
        str(FONT_DIR / f"oswald-latin-{weight}-normal.woff"),
        size,
        layout_engine=ImageFont.Layout.BASIC,
    )


@dataclass(frozen=True)
class Grid:
    cols: int
    rows: int
    icon: int
    cell_width: int
    cell_height: int


@dataclass(frozen=True)
class Box:
    x: int
    y: int
    width: int
    height: int


def best_grid(n: int) -> Grid:
    """The column count that gives ``n`` items the biggest icons."""
    n = max(n, 1)
    best: tuple[int, int, int, int, int] | None = None
    for cols in range(1, n + 1):
        rows = math.ceil(n / cols)
        width = (WIDTH - 2 * MARGIN - (cols - 1) * GAP) // cols
        height = (BODY_BOTTOM - BODY_TOP - (rows - 1) * GAP) // rows
        icon = min(width - 2 * PAD, height - LABEL - 2 * PAD, ICON_MAX)
        if best is None or icon > best[2]:
            best = (cols, rows, icon, width, height)
    assert best is not None
    cols, rows, icon, width, height = best
    return Grid(
        cols=cols,
        rows=rows,
        icon=icon,
        cell_width=min(width, max(icon + 2 * PAD, CELL_MIN_WIDTH)),
        cell_height=min(height, icon + LABEL + 2 * PAD),
    )


def layout(n: int) -> tuple[Grid, list[Box]]:
    """Cell boxes for ``n`` items: rows centred on the body, a short last row centred."""
    grid = best_grid(n)
    block = grid.rows * grid.cell_height + (grid.rows - 1) * GAP
    top = BODY_TOP + (BODY_BOTTOM - BODY_TOP - block) // 2
    boxes = []
    for i in range(n):
        row, col = divmod(i, grid.cols)
        in_row = min(grid.cols, n - row * grid.cols)
        left = (WIDTH - (in_row * grid.cell_width + (in_row - 1) * GAP)) // 2
        boxes.append(
            Box(
                left + col * (grid.cell_width + GAP),
                top + row * (grid.cell_height + GAP),
                grid.cell_width,
                grid.cell_height,
            )
        )
    return grid, boxes


def _wrap(text: str, font: ImageFont.FreeTypeFont, width: int) -> tuple[list[str], bool]:
    """Up to two lines within ``width``; True when anything had to be cut."""
    lines: list[str] = []
    current = ""
    for word in text.split():
        candidate = f"{current} {word}".strip()
        if current and font.getlength(candidate) > width:
            lines.append(current)
            current = word
        else:
            current = candidate
    lines.append(current)
    if len(lines) > 2:
        lines = [lines[0], " ".join(lines[1:])]
    cut = False
    fitted = []
    for line in lines:
        if font.getlength(line) > width:
            cut = True
            while line and font.getlength(line + "…") > width:
                line = line[:-1]
            line = line.rstrip() + "…"
        fitted.append(line)
    return fitted, cut


def fit_name(text: str, width: int) -> tuple[ImageFont.FreeTypeFont, list[str]]:
    """The name in two lines at most: 20px, or 16px if 20px would cut it, then an ellipsis."""
    for size in NAME_SIZES:
        font = _font(500, size)
        lines, cut = _wrap(text, font, width)
        if not cut:
            break
    return font, lines


def decode_icon(data: bytes, size: int) -> Image.Image:
    """A PNG's bytes as an RGBA image no bigger than ``size`` square. Raises on anything
    odd (callers treat any exception as a failed icon): Pillow raises SyntaxError and
    EOFError on corrupt PNGs, not just OSError."""
    im = Image.open(BytesIO(data), formats=("PNG",))
    if im.width > MAX_ICON_SIDE or im.height > MAX_ICON_SIDE:
        raise ValueError(f"icon is {im.width}x{im.height}")
    im.load()
    im = im.convert("RGBA")
    im.thumbnail((size, size), Image.Resampling.LANCZOS)
    return im


def draw_card(
    cls: str,
    names: Sequence[str],
    icons: Sequence[Image.Image | None],
    class_icon: Image.Image | None,
) -> bytes:
    im = Image.new("RGB", (WIDTH, HEIGHT), PAPER)
    draw = ImageDraw.Draw(im)
    draw.rectangle((0, 0, WIDTH, BAND - 1), fill=GOLD_DEEP)
    draw.rectangle((0, BAND - 4, WIDTH, BAND - 1), fill=INK)
    mid = (BAND - 4) // 2
    if class_icon is not None:
        badge = class_icon.convert("RGBA")
        badge.thumbnail((64, 64), Image.Resampling.LANCZOS)
        im.paste(badge, (MARGIN, mid - badge.height // 2), badge)
    draw.text((MARGIN + 80, mid), f"{cls.upper()} LOADOUT", font=_font(700, 42), fill=INK, anchor="lm")
    draw.text((WIDTH - MARGIN, mid), BRAND, font=_font(500, 24), fill=INK, anchor="rm")

    grid, boxes = layout(len(names))
    for box, name, icon in zip(boxes, names, icons):
        right, bottom = box.x + box.width - 1, box.y + box.height - 1
        draw.rectangle((box.x, box.y, right, bottom), fill=PAPER_LIT, outline=INK, width=3)
        draw.rectangle((box.x, box.y, right, box.y + 5), fill=GOLD_DEEP)
        if icon is not None:
            icon.thumbnail((grid.icon, grid.icon), Image.Resampling.LANCZOS)
            im.paste(
                icon,
                (box.x + (box.width - icon.width) // 2, box.y + PAD + (grid.icon - icon.height) // 2),
                icon,
            )
        font, lines = fit_name(name, box.width - 2 * PAD)
        top = box.y + PAD + grid.icon + 4 + (LINE // 2 if len(lines) == 1 else 0)
        for j, line in enumerate(lines):
            draw.text((box.x + box.width // 2, top + j * LINE + LINE // 2), line, font=font, fill=INK, anchor="mm")

    out = BytesIO()
    im.save(out, "PNG")
    return out.getvalue()


@dataclass(frozen=True)
class RenderedImage:
    png: bytes
    complete: bool  # False when an icon that should have drawn didn't


@dataclass(frozen=True)
class _Icon:
    kind: Literal["none", "bytes", "gone", "failed"]
    url: str | None = None
    data: bytes = b""
    fresh: bool = False  # fetched this render, not yet in the icon cache


_GONE = object()


class _Lru:
    def __init__(self, size: int) -> None:
        self._size = size
        self._items: OrderedDict[object, object] = OrderedDict()

    def get(self, key: object) -> object | None:
        value = self._items.get(key)
        if value is not None:
            self._items.move_to_end(key)
        return value

    def put(self, key: object, value: object) -> None:
        self._items[key] = value
        self._items.move_to_end(key)
        while len(self._items) > self._size:
            self._items.popitem(last=False)


def _icon_url(item: Cosmetic) -> str | None:
    url = item.image_url_large or item.image_url
    return url if url and url.startswith(ICON_HOST) else None


class LoadoutImageService:
    def __init__(self, class_icon_dir: Path, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._class_icon_dir = class_icon_dir
        self._client = httpx.AsyncClient(
            headers={"User-Agent": USER_AGENT},
            timeout=httpx.Timeout(5.0),
            transport=transport,
        )
        self._pngs = _Lru(PNG_CACHE_SIZE)
        self._icons = _Lru(ICON_CACHE_SIZE)
        self._lock = asyncio.Lock()
        self._in_flight: dict[tuple[str, tuple[int, ...]], asyncio.Task[RenderedImage]] = {}

    @staticmethod
    def _key(cls: str, items: Sequence[Cosmetic]) -> tuple[str, tuple[int, ...]]:
        return cls, tuple(item.defindex for item in items)

    def cached(self, cls: str, items: Sequence[Cosmetic]) -> bytes | None:
        png = self._pngs.get(self._key(cls, items))
        return png if isinstance(png, bytes) else None

    def rendering(self, cls: str, items: Sequence[Cosmetic]) -> bool:
        """Whether this loadout is being drawn now, so ``render`` would join that draw."""
        return self._key(cls, items) in self._in_flight

    async def render(self, cls: str, items: Sequence[Cosmetic]) -> RenderedImage:
        """Draw ``items``; a request for a loadout already being drawn waits for that
        render instead of fetching and drawing it again (a new link's unfurlers tend
        to arrive together)."""
        key = self._key(cls, items)
        task = self._in_flight.get(key)
        if task is None:
            task = asyncio.ensure_future(self._render(cls, items))
            self._in_flight[key] = task
            task.add_done_callback(lambda done: self._finished(key, done))
        # Shielded: one waiter going away mustn't cancel the render the others share.
        return await asyncio.shield(task)

    def _finished(self, key: tuple[str, tuple[int, ...]], task: asyncio.Task[RenderedImage]) -> None:
        self._in_flight.pop(key, None)
        if not task.cancelled():
            task.exception()  # retrieved, so a render nobody waited for doesn't log as unhandled

    async def _render(self, cls: str, items: Sequence[Cosmetic]) -> RenderedImage:
        grid = best_grid(len(items))
        icons = await asyncio.gather(*(self._icon(_icon_url(item)) for item in items))
        names = [item.name for item in items]
        async with self._lock:
            png, decoded = await anyio.to_thread.run_sync(self._draw, cls, names, icons, grid.icon)
        complete = True
        for icon, ok in zip(icons, decoded):
            if icon.kind == "failed" or not ok:
                complete = False
            elif icon.kind == "bytes" and icon.fresh:
                self._icons.put(icon.url, icon.data)
        if complete:
            self._pngs.put(self._key(cls, items), png)
        return RenderedImage(png, complete)

    def _draw(self, cls: str, names: list[str], icons: list[_Icon], size: int) -> tuple[bytes, list[bool]]:
        images: list[Image.Image | None] = []
        decoded: list[bool] = []
        for icon in icons:
            if icon.kind != "bytes":
                images.append(None)
                decoded.append(True)
                continue
            try:
                images.append(decode_icon(icon.data, size))
                decoded.append(True)
            except Exception:
                images.append(None)
                decoded.append(False)
        return draw_card(cls, names, images, self._class_icon(cls)), decoded

    def _class_icon(self, cls: str) -> Image.Image | None:
        try:
            with Image.open(self._class_icon_dir / f"{cls.lower()}.png") as im:
                return im.convert("RGBA")
        except OSError:
            return None

    async def _icon(self, url: str | None) -> _Icon:
        if url is None:
            return _Icon("none")
        hit = self._icons.get(url)
        if hit is _GONE:
            return _Icon("gone", url)
        if isinstance(hit, bytes):
            return _Icon("bytes", url, hit)
        return await self._fetch_icon(url)

    async def _fetch_icon(self, url: str) -> _Icon:
        """Never raises: a failure is an outcome, so one icon can't sink the others."""
        try:
            async with asyncio.timeout(ICON_TIMEOUT_S):
                async with self._client.stream("GET", url) as res:
                    if res.status_code in (404, 410):
                        self._icons.put(url, _GONE)
                        return _Icon("gone", url)
                    if not res.is_success:
                        return _Icon("failed", url)
                    length = res.headers.get("content-length", "")
                    if length.isdigit() and int(length) > MAX_ICON_BYTES:
                        return _Icon("failed", url)
                    body = bytearray()
                    async for chunk in res.aiter_bytes():
                        body += chunk
                        if len(body) > MAX_ICON_BYTES:
                            return _Icon("failed", url)
                    return _Icon("bytes", url, bytes(body), fresh=True)
        except (TimeoutError, httpx.HTTPError):
            return _Icon("failed", url)
