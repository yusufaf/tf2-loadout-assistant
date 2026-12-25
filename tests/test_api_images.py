"""GET /og/b/<payload>.png, wired through create_app. Drawing is test_loadout_image.py's job."""

from __future__ import annotations

import base64
import json
from io import BytesIO

import httpx
from fastapi.testclient import TestClient
from PIL import Image

from tf2_loadout.api import create_app
from tf2_loadout.catalog import CatalogService
from tf2_loadout.loadout_image import LoadoutImageService
from tf2_loadout.models import Cosmetic
from tf2_loadout.pricing import PricingService

CDN = "https://media.steampowered.com/apps/440/icons/"
FEDORA = Cosmetic(1, "Spy Fedora", frozenset({"hat"}), ("Spy",), image_url_large=f"{CDN}1.png")
MASK = Cosmetic(2, "Spy Mask", frozenset({"face"}), ("Spy",), image_url_large=f"{CDN}2.png")
PYRO_HAT = Cosmetic(3, "Pyro Hat", frozenset({"hat"}), ("Pyro",), image_url_large=f"{CDN}3.png")


def _png() -> bytes:
    out = BytesIO()
    Image.new("RGBA", (64, 64), (200, 30, 30, 255)).save(out, "PNG")
    return out.getvalue()


class _Cdn:
    def __init__(self, status: dict[str, int] | None = None) -> None:
        self.status = status or {}
        self.requests: list[str] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        self.requests.append(url)
        status = self.status.get(url, 200)
        return httpx.Response(status, content=_png() if status == 200 else b"")


def _client(tmp_path, cdn: _Cdn | None = None, *, images: bool = True, **kwargs) -> TestClient:
    service = LoadoutImageService(tmp_path, transport=httpx.MockTransport(cdn or _Cdn())) if images else None
    app = create_app(CatalogService([FEDORA, MASK, PYRO_HAT]), PricingService({}), images=service, **kwargs)
    return TestClient(app)


def _legacy(cls: str, ids: list[int]) -> str:
    raw = json.dumps({"c": cls, "d": ids}, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def test_draws_a_loadout_png(tmp_path):
    res = _client(tmp_path).get("/og/b/1/spy/1-2.png")

    assert res.status_code == 200
    assert res.headers["content-type"] == "image/png"
    assert res.headers["cache-control"] == "public, max-age=86400"
    assert res.headers["x-image-complete"] == "1"
    assert Image.open(BytesIO(res.content)).size == (1200, 630)


def test_carries_the_security_headers(tmp_path):
    res = _client(tmp_path).get("/og/b/1/spy/1.png")

    assert res.headers["x-content-type-options"] == "nosniff"
    assert "content-security-policy" in res.headers


def test_answers_head(tmp_path):
    res = _client(tmp_path).head("/og/b/1/spy/1.png")

    assert res.status_code == 200
    assert res.headers["content-type"] == "image/png"


def test_slots_and_unknown_ids_share_the_plain_payloads_cache_entry(tmp_path):
    cdn = _Cdn()
    client = _client(tmp_path, cdn)

    first = client.get("/og/b/1/spy/1.png")
    second = client.get("/og/b/1/spy/1.p5027.e45-999999.png")
    third = client.get(f"/og/b/{_legacy('Spy', [1])}.png")

    assert first.content == second.content == third.content
    assert cdn.requests == [f"{CDN}1.png"]
    assert third.headers["x-image-complete"] == "1"


def test_reads_a_legacy_payload(tmp_path):
    res = _client(tmp_path).get(f"/og/b/{_legacy('Spy', [1, 2])}.png")

    assert res.status_code == 200


def test_a_broken_empty_or_unknown_loadout_is_a_404(tmp_path):
    client = _client(tmp_path)

    for path in ("/og/b/2/spy/1.png", "/og/b/1/spy.png", "/og/b/1/spy/999999.png", "/og/b/.png"):
        res = client.get(path)
        assert res.status_code == 404, path
        assert res.headers["content-type"] == "application/json"


def test_items_the_class_cannot_wear_are_left_out(tmp_path):
    client = _client(tmp_path)

    assert client.get("/og/b/1/pyro/1.png").status_code == 404
    assert client.get("/og/b/1/pyro/1.png").json() == {"detail": "no loadout to draw"}
    assert client.get("/og/b/1/spy/1.png").content == client.get("/og/b/1/spy/1-3.png").content


def test_without_the_png_suffix_is_a_404(tmp_path):
    assert _client(tmp_path).get("/og/b/1/spy/1").status_code == 404


def test_no_image_service_is_a_503(tmp_path):
    assert _client(tmp_path, images=False).get("/og/b/1/spy/1.png").status_code == 503


def test_a_missing_icon_is_drawn_but_not_kept(tmp_path):
    cdn = _Cdn({f"{CDN}2.png": 500})
    client = _client(tmp_path, cdn)

    res = client.get("/og/b/1/spy/1-2.png")

    assert res.status_code == 200
    assert res.headers["cache-control"] == "no-store"
    assert res.headers["x-image-complete"] == "0"
    client.get("/og/b/1/spy/1-2.png")
    assert cdn.requests.count(f"{CDN}2.png") == 2
