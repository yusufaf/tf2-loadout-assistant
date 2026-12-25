from __future__ import annotations

import asyncio
from io import BytesIO

import httpx
import pytest
from PIL import Image

from tf2_loadout import loadout_image
from tf2_loadout.loadout_image import (
    BODY_BOTTOM,
    BODY_TOP,
    HEIGHT,
    MARGIN,
    PAD,
    WIDTH,
    LoadoutImageService,
    _font,
    best_grid,
    decode_icon,
    draw_card,
    fit_name,
    layout,
)
from tf2_loadout.models import Cosmetic

CDN = "https://media.steampowered.com/apps/440/icons/"
RED, GREEN, BLUE = (200, 30, 30), (30, 200, 30), (30, 30, 200)


def png(color=RED, size=512, mode="RGBA") -> bytes:
    im = Image.new("RGB", (size, size), color)
    im = im.convert(mode)
    out = BytesIO()
    im.save(out, "PNG")
    return out.getvalue()


def item(defindex: int, *, large: str | None = None, small: str | None = None, name: str | None = None) -> Cosmetic:
    return Cosmetic(
        defindex,
        name or f"Item {defindex}",
        image_url=small,
        image_url_large=large if large is not None else f"{CDN}{defindex}_large.png",
    )


def open_png(data: bytes) -> Image.Image:
    im = Image.open(BytesIO(data))
    assert im.format == "PNG"
    return im.convert("RGB")


def icon_centre(n: int, i: int) -> tuple[int, int]:
    grid, boxes = layout(n)
    box = boxes[i]
    return box.x + box.width // 2, box.y + PAD + grid.icon // 2


def close(a, b, tol=12) -> bool:
    return all(abs(x - y) <= tol for x, y in zip(a, b))


@pytest.fixture
def class_dir(tmp_path):
    Image.new("RGB", (64, 64), BLUE).convert("P").save(tmp_path / "spy.png")
    return tmp_path


class Cdn:
    """A MockTransport handler serving PNGs by URL, counting requests."""

    def __init__(self, routes: dict[str, object]):
        self.routes = routes
        self.requests: list[str] = []

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        self.requests.append(url)
        route = self.routes.get(url, 404)
        if callable(route):
            return await route(request)
        if isinstance(route, int):
            return httpx.Response(route)
        return httpx.Response(200, content=route, headers={"content-type": "image/png"})


def service(class_dir, routes) -> tuple[LoadoutImageService, Cdn]:
    cdn = Cdn(routes)
    return LoadoutImageService(class_dir, transport=httpx.MockTransport(cdn)), cdn


class TestLayout:
    @pytest.mark.parametrize("n", range(1, 17))
    def test_cells_fit_the_canvas(self, n):
        grid, boxes = layout(n)
        assert grid.cols * grid.rows >= n
        assert len(boxes) == n
        for box in boxes:
            assert box.x >= MARGIN and box.x + box.width <= WIDTH - MARGIN
            assert box.y >= BODY_TOP and box.y + box.height <= BODY_BOTTOM
        assert grid.icon + 2 * PAD <= grid.cell_width

    def test_fewer_items_get_bigger_icons(self):
        assert best_grid(1).icon > best_grid(5).icon > best_grid(16).icon

    def test_a_short_name_stays_at_20px(self):
        font, lines = fit_name("Fancy Fedora", 200)
        assert font.size == 20 and lines == ["Fancy Fedora"]

    def test_a_long_name_wraps_then_shrinks_then_ellipsizes(self):
        width = 200
        name = "The Exceptionally Extraordinary Gentlemanly Counterfeit Spymaster's Overcoat"
        font, lines = fit_name(name, width)
        assert font.size == 16
        assert len(lines) <= 2
        assert all(font.getlength(line) <= width for line in lines)
        assert lines[-1].endswith("…")

    def test_a_single_overlong_word_is_cut(self):
        font, lines = fit_name("W" * 80, 120)
        assert all(font.getlength(line) <= 120 for line in lines)
        assert lines[-1].endswith("…")

    def test_the_ellipsis_glyph_is_in_the_font(self):
        assert _font(500, 20).getmask("…").getbbox() is not None


class TestDraw:
    @pytest.mark.parametrize("n", [1, 5, 16])
    def test_draws_a_1200x630_png(self, n, class_dir):
        icons = [decode_icon(png(RED), best_grid(n).icon) for _ in range(n)]
        data = draw_card("Spy", [f"Item {i}" for i in range(n)], icons, Image.open(class_dir / "spy.png"))
        im = open_png(data)
        assert im.size == (WIDTH, HEIGHT)
        assert close(im.getpixel(icon_centre(n, 0)), RED)

    def test_draws_without_a_class_icon_or_item_icons(self):
        im = open_png(draw_card("Spy", ["A", "B"], [None, None], None))
        assert im.size == (WIDTH, HEIGHT)

    def test_decode_icon_shrinks_to_the_grid(self):
        im = decode_icon(png(size=512), 120)
        assert im.mode == "RGBA" and im.width <= 120 and im.height <= 120

    @pytest.mark.parametrize("mode", ["P", "RGB"])
    def test_decode_icon_takes_palette_and_rgb_pngs(self, mode):
        assert decode_icon(png(GREEN, mode=mode), 100).mode == "RGBA"

    def test_decode_icon_refuses_an_oversized_image(self):
        with pytest.raises(ValueError):
            decode_icon(png(size=2000), 100)


class TestService:
    async def test_renders_with_the_large_icon(self, class_dir):
        svc, cdn = service(class_dir, {f"{CDN}1_large.png": png(RED)})
        result = await svc.render("Spy", [item(1)])
        assert result.complete
        assert cdn.requests == [f"{CDN}1_large.png"]
        assert close(open_png(result.png).getpixel(icon_centre(1, 0)), RED)

    async def test_falls_back_to_the_small_icon(self, class_dir):
        svc, cdn = service(class_dir, {f"{CDN}1.png": png(GREEN)})
        result = await svc.render("Spy", [item(1, large="", small=f"{CDN}1.png")])
        assert result.complete
        assert cdn.requests == [f"{CDN}1.png"]
        assert close(open_png(result.png).getpixel(icon_centre(1, 0)), GREEN)

    async def test_never_requests_another_host(self, class_dir):
        svc, cdn = service(class_dir, {})
        result = await svc.render("Spy", [item(1, large="https://evil.example/x.png"), item(2, large="")])
        assert cdn.requests == []
        assert result.complete  # no allowed URL is not a failure

    async def test_a_complete_render_is_cached(self, class_dir):
        svc, cdn = service(class_dir, {f"{CDN}1_large.png": png(RED)})
        first = await svc.render("Spy", [item(1)])
        assert svc.cached("Spy", [item(1)]) == first.png
        assert len(cdn.requests) == 1

    @pytest.mark.parametrize("route", [500, b"not a png", png(RED)[:60]])
    async def test_a_failed_icon_makes_the_render_incomplete_and_is_retried(self, class_dir, route):
        url = f"{CDN}1_large.png"
        svc, cdn = service(class_dir, {url: route, f"{CDN}2_large.png": png(GREEN)})
        result = await svc.render("Spy", [item(1), item(2)])
        assert not result.complete
        assert open_png(result.png).size == (WIDTH, HEIGHT)
        assert close(open_png(result.png).getpixel(icon_centre(2, 1)), GREEN)
        assert svc.cached("Spy", [item(1), item(2)]) is None
        await svc.render("Spy", [item(1), item(2)])
        assert cdn.requests.count(url) == 2
        assert cdn.requests.count(f"{CDN}2_large.png") == 1  # the good icon was cached

    async def test_concurrent_requests_for_one_loadout_share_a_render(self, class_dir):
        release = asyncio.Event()

        async def slow(request):
            await release.wait()
            return httpx.Response(200, content=png(RED))

        svc, cdn = service(class_dir, {f"{CDN}1_large.png": slow})
        first = asyncio.create_task(svc.render("Spy", [item(1)]))
        second = asyncio.create_task(svc.render("Spy", [item(1)]))
        await asyncio.sleep(0.05)
        assert svc.rendering("Spy", [item(1)])
        release.set()
        a, b = await asyncio.gather(first, second)
        assert a == b
        assert cdn.requests == [f"{CDN}1_large.png"]

    async def test_a_timed_out_icon_does_not_cancel_the_others(self, class_dir, monkeypatch):
        monkeypatch.setattr(loadout_image, "ICON_TIMEOUT_S", 0.2)
        never = asyncio.Event()

        async def hang(request):
            await never.wait()

        svc, _ = service(
            class_dir,
            {f"{CDN}1_large.png": png(RED), f"{CDN}2_large.png": hang, f"{CDN}3_large.png": png(BLUE)},
        )
        result = await svc.render("Spy", [item(1), item(2), item(3)])
        assert not result.complete
        im = open_png(result.png)
        assert close(im.getpixel(icon_centre(3, 0)), RED)
        assert close(im.getpixel(icon_centre(3, 2)), BLUE)

    async def test_a_transport_error_is_a_failed_icon(self, class_dir):
        async def boom(request):
            raise httpx.ConnectError("down")

        svc, _ = service(class_dir, {f"{CDN}1_large.png": boom})
        assert not (await svc.render("Spy", [item(1)])).complete

    @pytest.mark.parametrize("status", [404, 410])
    async def test_a_gone_icon_is_remembered_and_does_not_make_it_incomplete(self, class_dir, status):
        url = f"{CDN}1_large.png"
        svc, cdn = service(class_dir, {url: status, f"{CDN}2_large.png": png(GREEN)})
        result = await svc.render("Spy", [item(1)])
        assert result.complete
        assert svc.cached("Spy", [item(1)]) is not None
        await svc.render("Spy", [item(1), item(2)])
        assert cdn.requests.count(url) == 1

    async def test_an_oversized_body_is_a_failed_icon(self, class_dir, monkeypatch):
        monkeypatch.setattr(loadout_image, "MAX_ICON_BYTES", 100)
        svc, _ = service(class_dir, {f"{CDN}1_large.png": png(RED)})
        assert not (await svc.render("Spy", [item(1)])).complete

    async def test_an_oversized_image_is_a_failed_icon(self, class_dir):
        svc, _ = service(class_dir, {f"{CDN}1_large.png": png(RED, size=2000)})
        assert not (await svc.render("Spy", [item(1)])).complete

    @pytest.mark.parametrize("mode", ["P", "RGB"])
    async def test_palette_and_rgb_icons_draw(self, class_dir, mode):
        svc, _ = service(class_dir, {f"{CDN}1_large.png": png(GREEN, mode=mode)})
        result = await svc.render("Spy", [item(1)])
        assert result.complete
        assert close(open_png(result.png).getpixel(icon_centre(1, 0)), GREEN)

    async def test_any_decode_error_is_a_failed_icon_not_a_crash(self, class_dir, monkeypatch):
        def broken(data, size):
            raise SyntaxError("broken PNG file")

        monkeypatch.setattr(loadout_image, "decode_icon", broken)
        svc, _ = service(class_dir, {f"{CDN}1_large.png": png(RED)})
        result = await svc.render("Spy", [item(1)])
        assert not result.complete
        assert open_png(result.png).size == (WIDTH, HEIGHT)

    async def test_a_missing_class_icon_still_draws(self, tmp_path):
        svc, _ = service(tmp_path, {f"{CDN}1_large.png": png(RED)})
        assert (await svc.render("Spy", [item(1)])).complete
