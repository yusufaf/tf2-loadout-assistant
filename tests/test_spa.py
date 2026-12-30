"""The built frontend: SPA route fallback, Cache-Control, and response compression."""

from __future__ import annotations

import gzip
import json
from html.parser import HTMLParser
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from tf2_loadout.api import CompressResponses, create_app
from tf2_loadout.catalog import ALL_CLASSES, CatalogService
from tf2_loadout.models import Cosmetic
from tf2_loadout.pricing import PricingService
from tf2_loadout.loadout_image import LoadoutImageService
from tf2_loadout.spa import (
    IMMUTABLE,
    REVALIDATE,
    Page,
    cache_control,
    item_slug,
    json_ld_script,
    render_page,
    set_meta,
    spa_status,
)

INDEX = b'<!doctype html><div id="root"></div>'
ASSET_JS = b"export const answer = () => 42;\n" * 64
FONT = bytes(range(256)) * 4
FRONTEND = Path(__file__).resolve().parents[1] / "frontend"


@pytest.fixture
def dist(tmp_path: Path) -> Path:
    (tmp_path / "assets").mkdir()
    (tmp_path / "classes").mkdir()
    (tmp_path / "index.html").write_bytes(INDEX)
    (tmp_path / "assets" / "index-abc123.js").write_bytes(ASSET_JS)
    (tmp_path / "assets" / "font-abc.woff2").write_bytes(FONT)
    (tmp_path / "favicon.svg").write_bytes(b"<svg xmlns='http://www.w3.org/2000/svg'/>")
    (tmp_path / "classes" / "spy.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    return tmp_path


def _catalog(count: int = 1) -> CatalogService:
    items = [Cosmetic(1, "Spy Fedora", frozenset({"hat"}), ("Spy",), "misc", "img1")]
    items += [
        Cosmetic(100 + i, f"Filler Hat {i}", frozenset({"hat"}), ("Spy",), "misc", f"img{i}")
        for i in range(count - 1)
    ]
    return CatalogService(items)


def _client(dist: Path | None, count: int = 1) -> TestClient:
    return TestClient(create_app(_catalog(count), PricingService({}), frontend_dist=dist))


def _is_index(r) -> bool:
    return r.content == INDEX and r.headers["content-type"].startswith("text/html")


def test_root_serves_index_with_no_cache(dist):
    r = _client(dist).get("/")
    assert r.status_code == 200
    assert _is_index(r)
    assert r.headers["cache-control"] == REVALIDATE


@pytest.mark.parametrize("cls", ALL_CLASSES)
def test_each_class_path_serves_index(dist, cls):
    r = _client(dist).get(f"/{cls.lower()}")
    assert r.status_code == 200
    assert _is_index(r)
    assert r.headers["cache-control"] == REVALIDATE


def test_capitalised_class_path_is_not_a_route(dist):
    r = _client(dist).get("/Spy")
    assert r.status_code == 404
    assert r.headers["content-type"].startswith("application/json")


@pytest.mark.parametrize("path", ["/item/1-spy-fedora", "/item/1"])
def test_item_path_with_and_without_name_serves_index(dist, path):
    r = _client(dist).get(path)
    assert r.status_code == 200
    assert _is_index(r)


def test_unknown_item_serves_index_with_404(dist):
    r = _client(dist).get("/item/999-nope")
    assert r.status_code == 404
    assert _is_index(r)
    assert r.headers["cache-control"] == REVALIDATE


def test_non_numeric_item_is_not_a_route(dist):
    r = _client(dist).get("/item/abc")
    assert r.status_code == 404
    assert r.headers["content-type"].startswith("application/json")


@pytest.mark.parametrize("path", ["/b/eyJjIjoiU3B5IiwiZCI6WzFdfQ", "/b/1/spy/55.p5027.e45-223"])
def test_build_path_serves_index(dist, path):
    r = _client(dist).get(path)
    assert r.status_code == 200
    assert _is_index(r)


@pytest.mark.parametrize("path", ["/nope", "/b/", "/item/"])
def test_unknown_path_keeps_json_404(dist, path):
    r = _client(dist).get(path)
    assert r.status_code == 404
    assert r.headers["content-type"].startswith("application/json")


def test_api_routes_still_win(dist):
    client = _client(dist)
    assert client.get("/healthz").json()["status"] == "ok"
    assert client.get("/cosmetics").json()["items"][0]["defindex"] == 1


def test_hashed_assets_are_immutable(dist):
    r = _client(dist).get("/assets/index-abc123.js")
    assert r.status_code == 200
    assert r.headers["cache-control"] == IMMUTABLE


def test_public_files_get_no_cache_control_header(dist):
    r = _client(dist).get("/favicon.svg")
    assert r.status_code == 200
    assert "cache-control" not in r.headers
    assert "etag" in r.headers


def test_spa_fallback_revalidates_to_304(dist):
    client = _client(dist)
    first = client.get("/spy")
    r = client.get("/spy", headers={"If-None-Match": first.headers["etag"]})
    assert r.status_code == 304
    assert r.headers["cache-control"] == REVALIDATE


def test_spa_fallback_rejects_post(dist):
    r = _client(dist).post("/spy", headers={"Origin": "http://testserver"})
    assert r.status_code == 405


def test_spa_fallback_carries_security_headers(dist):
    r = _client(dist).get("/spy")
    assert "content-security-policy" in r.headers
    assert r.headers["x-content-type-options"] == "nosniff"


def test_no_dist_means_no_frontend():
    client = _client(None)
    assert client.get("/spy").status_code == 404
    assert client.get("/").status_code == 404


def _known(defindex: int) -> bool:
    return defindex == 1


def _known_region(slug: str) -> bool:
    return slug in {"hat", "whole-head"}


@pytest.mark.parametrize(
    ("path", "status"),
    [
        ("/spy", 200),
        ("/heavy", 200),
        ("/Spy", None),
        ("/spy/", None),
        ("/item/1", 200),
        ("/item/1-spy-fedora", 200),
        ("/item/2-other", 404),
        ("/item/0", None),
        ("/item/01", None),
        ("/item/12345678901", None),
        ("/item/abc", None),
        ("/item/1/x", None),
        ("/item/1\u0662", None),
        ("/regions", 200),
        ("/regions/", None),
        ("/region/hat", 200),
        ("/region/whole-head", 200),
        ("/region/nope", 404),
        ("/region/Hat", None),
        ("/region/whole_head", None),
        ("/region/-hat", None),
        ("/region/", None),
        ("/region/hat/x", None),
        ("/b/eyJ", 200),
        ("/b/a/b", 200),
        ("/b/1/spy/55.p5027.e45-223", 200),
        ("/b/", None),
        ("/b", None),
        ("/", 200),
        ("/nope", None),
    ],
)
def test_spa_status(path, status):
    assert spa_status(path, _known, _known_region) == status


@pytest.mark.parametrize(
    ("relative", "expected"),
    [
        ("index.html", REVALIDATE),
        ("assets/index-abc123.js", IMMUTABLE),
        ("assets/font-abc.woff2", IMMUTABLE),
        ("favicon.svg", None),
        ("classes/spy.png", None),
    ],
)
def test_cache_control(relative, expected):
    assert cache_control(relative) == expected


def test_large_json_is_gzipped(dist):
    r = _client(dist, count=40).get("/cosmetics?limit=0", headers={"Accept-Encoding": "gzip"})
    assert r.status_code == 200
    assert r.headers["content-encoding"] == "gzip"
    assert "accept-encoding" in r.headers["vary"].lower()
    assert len(r.json()["items"]) == 40


def test_hashed_asset_is_gzipped(dist):
    r = _client(dist).get("/assets/index-abc123.js", headers={"Accept-Encoding": "gzip"})
    assert r.headers["content-encoding"] == "gzip"
    assert r.content == ASSET_JS


def test_already_compressed_files_are_not_gzipped(dist):
    r = _client(dist).get("/assets/font-abc.woff2", headers={"Accept-Encoding": "gzip"})
    assert r.status_code == 200
    assert "content-encoding" not in r.headers
    assert r.content == FONT


def test_range_request_is_not_gzipped(dist):
    r = _client(dist).get(
        "/assets/index-abc123.js",
        headers={"Accept-Encoding": "gzip", "Range": "bytes=0-9"},
    )
    assert r.status_code == 206
    assert "content-encoding" not in r.headers
    assert r.content == ASSET_JS[:10]


async def _streamed(scope, receive, send):
    chunk = b'{"type":"progress","detail":"' + b"x" * 300 + b'"}\n'
    await send(
        {
            "type": "http.response.start",
            "status": 200,
            "headers": [(b"content-type", b"application/x-ndjson")],
        }
    )
    for _ in range(3):
        await send({"type": "http.response.body", "body": chunk, "more_body": True})
    await send({"type": "http.response.body", "body": b"", "more_body": False})


async def _drive(path: str) -> list[dict]:
    sent: list[dict] = []
    scope = {
        "type": "http",
        "method": "POST",
        "path": path,
        "headers": [(b"accept-encoding", b"gzip")],
    }

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        sent.append(message)

    await CompressResponses(_streamed)(scope, receive, send)
    return sent


async def test_chat_stream_is_never_gzipped():
    sent = await _drive("/chat/stream")
    start = sent[0]
    assert b"content-encoding" not in dict(start["headers"])
    bodies = [m["body"] for m in sent[1:] if m["body"]]
    assert len(bodies) == 3
    assert all(b.startswith(b'{"type":"progress"') for b in bodies)


async def test_other_streams_are_gzipped():
    sent = await _drive("/other")
    assert dict(sent[0]["headers"])[b"content-encoding"] == b"gzip"
    body = b"".join(m["body"] for m in sent[1:])
    assert gzip.decompress(body).count(b'"progress"') == 3


class _ScriptScan(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.scripts: list[dict[str, str | None]] = []

    def handle_starttag(self, tag, attrs):
        if tag == "script":
            self.scripts.append(dict(attrs))


def test_analytics_ignores_query_strings():
    scan = _ScriptScan()
    scan.feed((FRONTEND / "index.html").read_text(encoding="utf-8"))
    umami = [s for s in scan.scripts if "analytics.yusufaf.dev" in (s.get("src") or "")]
    assert len(umami) == 1
    # Every search keystroke rewrites ?q=; without this each one is a pageview.
    assert umami[0].get("data-exclude-search") == "true"


# --- /b/ pages name their own loadout image ---------------------------------------

BASE = "https://tf2.example"
META_KEYS = ("og:url", "og:image", "og:image:alt", "twitter:image", "twitter:image:alt")


class _MetaScan(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.meta: dict[str, str] = {}

    def handle_starttag(self, tag, attrs):
        if tag == "meta":
            a = dict(attrs)
            key = a.get("property") or a.get("name")
            if key:
                self.meta[key] = a.get("content") or ""


def _meta(html: str) -> dict[str, str]:
    scan = _MetaScan()
    scan.feed(html)
    return scan.meta


@pytest.fixture
def real_dist(dist: Path) -> Path:
    (dist / "index.html").write_bytes((FRONTEND / "index.html").read_bytes())
    return dist


def _meta_client(dist: Path, items=None, *, images=True, base: str | None = BASE) -> TestClient:
    catalog = CatalogService(items or [Cosmetic(1, "Spy Fedora", frozenset({"hat"}), ("Spy",))])
    return TestClient(
        create_app(
            catalog,
            PricingService({}),
            frontend_dist=dist,
            images=LoadoutImageService(dist / "classes") if images else None,
            public_base_url=base,
        )
    )


GENERIC_TEXT = (FRONTEND / "index.html").read_text(encoding="utf-8")
GENERIC = _meta(GENERIC_TEXT)


def test_a_build_page_names_its_own_image(real_dist):
    r = _meta_client(real_dist).get("/b/1/spy/1")

    assert r.status_code == 200
    meta = _meta(r.text)
    assert meta["og:image"] == f"{BASE}/og/b/1/spy/1.png"
    assert meta["twitter:image"] == f"{BASE}/og/b/1/spy/1.png"
    assert meta["og:url"] == f"{BASE}/b/1/spy/1"
    assert meta["og:image:alt"] == meta["twitter:image:alt"] == "Spy loadout: Spy Fedora"
    assert meta["og:title"] == "Spy loadout: Spy Fedora — TF2 Loadout Assistant"
    assert r.headers["cache-control"] == REVALIDATE


def test_a_legacy_build_page_names_the_canonical_image(real_dist):
    r = _meta_client(real_dist).get("/b/eyJjIjoiU3B5IiwiZCI6WzFdfQ")  # {"c":"Spy","d":[1]}

    assert _meta(r.text)["og:image"] == f"{BASE}/og/b/1/spy/1.png"


def test_unknown_ids_never_reach_the_tags(real_dist):
    meta = _meta(_meta_client(real_dist).get("/b/1/spy/1.p5027-999999").text)

    assert meta["og:url"] == f"{BASE}/b/1/spy/1"
    assert meta["og:image"] == f"{BASE}/og/b/1/spy/1.png"


def test_items_the_class_cannot_wear_never_reach_the_tags(real_dist):
    items = [
        Cosmetic(1, "Spy Fedora", frozenset({"hat"}), ("Spy",)),
        Cosmetic(2, "Pyro Hat", frozenset({"hat"}), ("Pyro",)),
    ]
    client = _meta_client(real_dist, items)

    meta = _meta(client.get("/b/1/spy/1-2-999999").text)
    assert meta["og:image"] == f"{BASE}/og/b/1/spy/1.png"
    assert meta["og:image:alt"] == "Spy loadout: Spy Fedora"
    # The card still opens the loadout as shared, less only the unknown id.
    assert meta["og:url"] == f"{BASE}/b/1/spy/1-2"
    # Nothing drawable: the site card, but the title still names the item, since the
    # tray keeps it; only the picture leaves it out.
    only_pyro = _meta(client.get("/b/1/spy/2").text)
    assert only_pyro["og:image"] == f"{BASE}/og-image.png"
    assert only_pyro["og:image:alt"] == GENERIC["og:image:alt"]
    assert only_pyro["og:title"] == "Spy loadout: Pyro Hat — TF2 Loadout Assistant"


def test_an_item_name_is_escaped(real_dist):
    odd = Cosmetic(1, 'Hat "x" <b> \\1', frozenset({"hat"}), ("Spy",))
    r = _meta_client(real_dist, [odd]).get("/b/1/spy/1")

    assert '<b>' not in r.text
    assert _meta(r.text)["og:image:alt"] == 'Spy loadout: Hat "x" <b> \\1'


@pytest.mark.parametrize("path", ["/b/2/spy/1", "/b/1/nobody/1"])
def test_an_undecodable_build_gets_only_the_origin(real_dist, path):
    r = _meta_client(real_dist).get(path)

    assert r.status_code == 200
    scan, meta = scan_page(r.text), _meta(r.text)
    assert scan.title == scan_page(GENERIC_TEXT).title
    assert scan.canonical == meta["og:url"] == f"{BASE}/"
    assert meta["og:image"] == f"{BASE}/og-image.png"
    assert meta["og:title"] == GENERIC["og:title"]
    assert scan.robots is None
    assert scan.json_ld == []
    assert scan.root_text == ""


def test_no_public_base_url_keeps_the_built_page(real_dist):
    built = (FRONTEND / "index.html").read_bytes()
    assert _meta_client(real_dist, base=None).get("/b/1/spy/1").content == built


def test_a_build_page_revalidates_to_304(real_dist):
    client = _meta_client(real_dist)
    first = client.get("/b/1/spy/1")
    r = client.get("/b/1/spy/1", headers={"If-None-Match": first.headers["etag"]})

    assert r.status_code == 304
    assert r.headers["cache-control"] == REVALIDATE


def test_set_meta_finds_every_tag_in_the_real_index():
    page = (FRONTEND / "index.html").read_text(encoding="utf-8")
    rewritten = _meta(set_meta(page, {k: f"new {k}" for k in META_KEYS}))

    for key in META_KEYS:
        assert rewritten[key] == f"new {key}"


def test_set_meta_leaves_a_missing_tag_alone():
    page = '<meta property="og:title" content="x" />'
    assert set_meta(page, {"og:image": "y"}) == page


# --- the per-route renderer ---------------------------------------------------------

# Mirrors the itemSlug cases in frontend/src/routes.test.ts verbatim.
@pytest.mark.parametrize(
    ("defindex", "name", "slug"),
    [
        (30085, "The Macho Mann", "30085-the-macho-mann"),
        (1, "Gentleman's Gatsby", "1-gentlemans-gatsby"),
        (2, "Pyro’s Beanie", "2-pyros-beanie"),
        (3, "Le Héros", "3-le-heros"),
        (4, "!!!", "4"),
        (5, "  -- Hat (2024) --  ", "5-hat-2024"),
    ],
)
def test_item_slug(defindex, name, slug):
    assert item_slug(defindex, name) == slug


class _PageScan(HTMLParser):
    """What a crawler reads off a rendered page."""

    def __init__(self) -> None:
        super().__init__()
        self.title = ""
        self.canonical: str | None = None
        self.robots: str | None = None
        self.json_ld: list[str] = []
        self.root_text = ""
        self.root_links: list[str] = []
        self._in_title = False
        self._in_ld = False
        self._root_depth = 0

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "title":
            self._in_title = True
        elif tag == "link" and a.get("rel") == "canonical":
            self.canonical = a.get("href")
        elif tag == "meta" and a.get("name") == "robots":
            self.robots = a.get("content")
        elif tag == "script" and a.get("type") == "application/ld+json":
            self._in_ld = True
            self.json_ld.append("")
        if self._root_depth:
            self._root_depth += 1
            if tag == "a":
                self.root_links.append(a.get("href") or "")
        elif tag == "div" and a.get("id") == "root":
            self._root_depth = 1

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if self._root_depth > 1:
            self._root_depth -= 1

    def handle_endtag(self, tag):
        if tag == "title":
            self._in_title = False
        elif tag == "script":
            self._in_ld = False
        if self._root_depth:
            self._root_depth -= 1

    def handle_data(self, data):
        if self._in_title:
            self.title += data
        if self._in_ld:
            self.json_ld[-1] += data
        if self._root_depth:
            self.root_text += data


def scan_page(text: str) -> _PageScan:
    scan = _PageScan()
    scan.feed(text)
    return scan


FULL_PAGE = Page(
    url="https://tf2.example/spy",
    image="https://tf2.example/og/b/1/spy/1.png",
    title="Spy cosmetics — TF2 Loadout Assistant",
    description="All the Spy hats.",
    image_alt="A Spy hat",
    json_ld=({"@context": "https://schema.org", "@type": "WebPage", "name": "Spy"},),
    body='<div class="crawl"><h1>Spy cosmetics</h1><a href="/spy">Spy</a></div>',
    robots="noindex",
)


def _index_pages() -> list[Path]:
    return [FRONTEND / "index.html", FRONTEND / "dist" / "index.html"]


@pytest.mark.parametrize("index", _index_pages(), ids=lambda p: p.parent.name)
def test_render_page_finds_every_marker_in_the_real_index(index: Path):
    if not index.exists():
        pytest.skip(f"{index} not built")
    rendered = render_page(index.read_text(encoding="utf-8"), FULL_PAGE)

    scan = scan_page(rendered)
    meta = _meta(rendered)
    assert scan.title == FULL_PAGE.title
    assert scan.canonical == FULL_PAGE.url
    assert scan.robots == "noindex"
    assert [json.loads(s) for s in scan.json_ld] == list(FULL_PAGE.json_ld)
    assert "Spy cosmetics" in scan.root_text
    assert scan.root_links == ["/spy"]
    for key in ("og:title", "twitter:title"):
        assert meta[key] == FULL_PAGE.title
    for key in ("description", "og:description", "twitter:description"):
        assert meta[key] == FULL_PAGE.description
    for key in ("og:url",):
        assert meta[key] == FULL_PAGE.url
    for key in ("og:image", "twitter:image"):
        assert meta[key] == FULL_PAGE.image
    for key in ("og:image:alt", "twitter:image:alt"):
        assert meta[key] == FULL_PAGE.image_alt


def test_render_page_keeps_the_built_copy_for_none_fields():
    built = (FRONTEND / "index.html").read_text(encoding="utf-8")
    rendered = render_page(built, Page(url="https://tf2.example/", image="https://tf2.example/i.png"))

    before, after = scan_page(built), scan_page(rendered)
    assert after.title == before.title
    assert after.robots is None
    assert after.json_ld == []
    assert after.root_text == ""
    for key in ("description", "og:title", "og:description", "og:image:alt"):
        assert _meta(rendered)[key] == GENERIC[key]
    assert after.canonical == "https://tf2.example/"


def test_json_ld_cannot_close_its_script():
    data = {"name": "</script><script>alert(1)</script>&"}
    out = json_ld_script(data)

    inner = out.removeprefix('<script type="application/ld+json">').removesuffix("</script>")
    assert "<" not in inner and ">" not in inner and "&" not in inner
    assert json.loads(inner) == data


def test_render_page_escapes_the_title():
    built = (FRONTEND / "index.html").read_text(encoding="utf-8")
    name = 'Hat "x" <b> \\1 & co'
    rendered = render_page(built, Page(url="https://tf2.example/", image="i", title=name))

    assert "<b>" not in rendered
    assert scan_page(rendered).title == name
    assert _meta(rendered)["og:title"] == name
