"""Server-rendered pages: each route's title, description, canonical URL, JSON-LD and
crawlable block, and the catalog-driven sitemap."""

from __future__ import annotations

import json
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from test_spa import FRONTEND, GENERIC, _meta, scan_page

from tf2_loadout.api import create_app
from tf2_loadout.catalog import ALL_CLASSES, CatalogService
from tf2_loadout.loadout_image import LoadoutImageService
from tf2_loadout.models import Cosmetic, Price
from tf2_loadout.pages import format_price
from tf2_loadout.pricing import PricingService

BASE = "https://tf2.example"
SITE = "TF2 Loadout Assistant"
BUILT = (FRONTEND / "index.html").read_bytes()
BUILT_TITLE = scan_page(BUILT.decode("utf-8")).title

ITEMS = [
    Cosmetic(
        1,
        "Spy Fedora",
        frozenset({"hat"}),
        ("Spy",),
        image_url="https://media.steampowered.com/small.png",
        image_url_large="https://media.steampowered.com/x.png",
    ),
    Cosmetic(2, "Pyro Hat", frozenset({"hat"}), ("Pyro",)),
    Cosmetic(3, "All Hat", frozenset({"hat"}), ALL_CLASSES, paintable=True),
    # No class can wear it: an explicit empty used_by_classes.
    Cosmetic(4, "Nobody Hat", frozenset({"hat"}), ()),
]


@pytest.fixture
def dist(tmp_path: Path) -> Path:
    (tmp_path / "classes").mkdir()
    (tmp_path / "index.html").write_bytes(BUILT)
    return tmp_path


def _client(dist: Path, items=None, *, images=True, base: str | None = BASE) -> TestClient:
    return TestClient(
        create_app(
            CatalogService(items or ITEMS),
            PricingService({1: Price("metal", 2.5)}),
            frontend_dist=dist,
            images=LoadoutImageService(dist / "classes") if images else None,
            public_base_url=base,
        )
    )


@pytest.fixture
def client(dist: Path) -> TestClient:
    return _client(dist)


def _ld(text: str) -> list[dict]:
    return [json.loads(s) for s in scan_page(text).json_ld]


@pytest.mark.parametrize("path", ["/", "/index.html"])
def test_home_names_its_origin_and_links_every_class(client, path):
    r = client.get(path)

    assert r.status_code == 200
    scan, meta = scan_page(r.text), _meta(r.text)
    assert scan.canonical == meta["og:url"] == f"{BASE}/"
    assert meta["og:image"] == meta["twitter:image"] == f"{BASE}/og-image.png"
    assert scan.title == BUILT_TITLE
    assert meta["description"] == GENERIC["description"]
    assert _ld(r.text) == [
        {"@context": "https://schema.org", "@type": "WebSite", "name": SITE, "url": f"{BASE}/"}
    ]
    assert scan.root_links == [*(f"/{c.lower()}" for c in ALL_CLASSES), "/regions"]
    assert scan.robots is None


def test_home_head_works(client):
    r = client.head("/")
    assert r.status_code == 200
    assert r.content == b""


def test_home_rejects_post(client):
    assert client.post("/").status_code == 405


def test_class_page(client):
    r = client.get("/spy?q=x")

    scan, meta = scan_page(r.text), _meta(r.text)
    assert scan.title == meta["og:title"] == meta["twitter:title"] == f"Spy cosmetics — {SITE}"
    assert "the 2 TF2 cosmetics the Spy can wear" in meta["description"]
    assert meta["og:description"] == meta["description"]
    assert scan.canonical == meta["og:url"] == f"{BASE}/spy"
    (ld,) = _ld(r.text)
    assert ld["@type"] == "CollectionPage"
    assert ld["url"] == f"{BASE}/spy"
    assert "Spy cosmetics" in scan.root_text
    assert "/regions" in scan.root_links


def test_item_page(client):
    r = client.get("/item/1")

    assert r.status_code == 200
    scan, meta = scan_page(r.text), _meta(r.text)
    assert scan.canonical == meta["og:url"] == f"{BASE}/item/1-spy-fedora"
    assert scan.title == f"Spy Fedora: equip region and conflicts — {SITE}"
    assert "for Spy" in meta["description"]
    assert "Equip regions: hat." in meta["description"]
    assert "Can't be worn with other hat cosmetics." in meta["description"]
    assert "2.5 ref" in meta["description"]
    assert meta["og:image"] == meta["twitter:image"] == f"{BASE}/og/b/1/spy/1.png"
    assert meta["og:image:alt"] == "Spy Fedora, a TF2 cosmetic for Spy"
    (ld,) = _ld(r.text)
    assert ld["@type"] == "ItemPage"
    assert ld["image"] == "https://media.steampowered.com/x.png"
    assert scan.root_links == ["/region/hat", "/spy"]


def test_all_class_item_page(client):
    r = client.get("/item/3-whatever")

    scan, meta = scan_page(r.text), _meta(r.text)
    assert "for all classes" in meta["description"]
    assert "Paintable." in meta["description"]
    assert "Price estimate" not in meta["description"]
    # Spy can wear it, so that's the class the item URL opens on.
    assert meta["og:image"] == f"{BASE}/og/b/1/spy/3.png"
    assert scan.canonical == f"{BASE}/item/3-all-hat"


def test_an_item_spy_cannot_wear_heads_its_image_with_its_own_class(client):
    meta = _meta(client.get("/item/2").text)

    assert meta["og:image"] == f"{BASE}/og/b/1/pyro/2.png"
    assert "for Pyro" in meta["description"]


def test_an_item_no_class_can_wear(client):
    r = client.get("/item/4")

    assert r.status_code == 200
    scan, meta = scan_page(r.text), _meta(r.text)
    assert scan.title == f"Nobody Hat: equip region and conflicts — {SITE}"
    assert meta["og:image"] == f"{BASE}/og-image.png"
    assert meta["og:image:alt"] == GENERIC["og:image:alt"]
    assert meta["description"].startswith("Nobody Hat: a TF2 cosmetic. Equip regions: hat.")
    # Its region has a page because other items use it.
    assert scan.root_links == ["/region/hat"]


MASKED = CatalogService(
    [
        Cosmetic(1, "Spy Fedora", frozenset({"hat"}), ("Spy",)),
        Cosmetic(2, "Pyro Hat", frozenset({"hat"}), ("Pyro",)),
        Cosmetic(3, "Full Mask", frozenset({"whole_head"}), ("Spy",)),
        # Nothing wearable uses "tail", so it has no page to link to.
        Cosmetic(4, "Nobody Tail", frozenset({"tail"}), ()),
    ],
    {"hat": frozenset({"whole_head"}), "whole_head": frozenset({"hat"})},
)


@pytest.fixture
def masked(dist: Path) -> TestClient:
    return TestClient(
        create_app(MASKED, PricingService({}), frontend_dist=dist, public_base_url=BASE)
    )


def test_region_index_page(masked):
    r = masked.get("/regions")

    assert r.status_code == 200
    scan, meta = scan_page(r.text), _meta(r.text)
    title = f"TF2 equip regions and which cosmetics conflict — {SITE}"
    assert scan.title == meta["og:title"] == title
    assert "hat with whole head" in meta["description"]
    assert scan.canonical == meta["og:url"] == f"{BASE}/regions"
    (ld,) = _ld(r.text)
    assert (ld["@type"], ld["url"]) == ("CollectionPage", f"{BASE}/regions")
    assert ld["description"] == meta["description"]
    assert scan.root_links[:2] == ["/region/hat", "/region/whole-head"]
    assert scan.robots is None


def test_region_page(masked):
    r = masked.get("/region/whole-head")

    assert r.status_code == 200
    scan, meta = scan_page(r.text), _meta(r.text)
    title = f"TF2 whole head equip region: cosmetics and conflicts — {SITE}"
    assert scan.title == meta["og:title"] == title
    assert meta["description"].startswith("One TF2 cosmetic uses the whole head equip region")
    assert "It can't be worn with a hat cosmetic." in meta["description"]
    assert meta["og:image"] == f"{BASE}/og-image.png"
    assert scan.canonical == meta["og:url"] == f"{BASE}/region/whole-head"
    (ld,) = _ld(r.text)
    assert (ld["@type"], ld["url"]) == ("CollectionPage", f"{BASE}/region/whole-head")
    assert scan.root_links == ["/regions", "/region/hat", "/item/3-full-mask", "/spy"]
    assert scan.robots is None


def test_a_region_page_links_the_classes_that_can_wear_it(masked):
    links = scan_page(masked.get("/region/hat").text).root_links

    assert links[-2:] == ["/pyro", "/spy"]


def test_a_region_page_links_its_first_24_items(dist):
    items = [Cosmetic(i, f"Hat {i:02}", frozenset({"hat"}), ("Spy",)) for i in range(1, 31)]

    links = scan_page(_client(dist, items).get("/region/hat").text).root_links

    assert [p for p in links if p.startswith("/item/")] == [
        f"/item/{i}-hat-{i:02}" for i in range(1, 25)
    ]


def test_unknown_region_page_is_generic_404(client):
    r = client.get("/region/nope")

    assert r.status_code == 404
    assert r.headers["content-type"].startswith("text/html")
    scan = scan_page(r.text)
    assert scan.title == BUILT_TITLE
    assert scan.canonical == f"{BASE}/"
    assert scan.json_ld == []


def test_an_item_links_only_regions_with_a_page(masked):
    assert scan_page(masked.get("/item/4").text).root_links == []


def test_unknown_item_page_is_generic_404(client):
    r = client.get("/item/999999")

    assert r.status_code == 404
    scan = scan_page(r.text)
    assert scan.title == BUILT_TITLE
    assert scan.canonical == f"{BASE}/"
    assert scan.json_ld == []
    assert scan.root_text == ""


def test_build_page(client):
    r = client.get("/b/1/spy/1-2-999999")

    assert r.status_code == 200
    scan, meta = scan_page(r.text), _meta(r.text)
    assert scan.title == f"Spy loadout: Spy Fedora, Pyro Hat — {SITE}"
    assert meta["og:url"] == scan.canonical == f"{BASE}/b/1/spy/1-2"
    assert meta["og:image"] == f"{BASE}/og/b/1/spy/1.png"
    assert scan.robots == "noindex"
    assert scan.json_ld == []
    assert scan.root_links == ["/item/1-spy-fedora", "/item/2-pyro-hat"]


def test_a_long_build_names_three_items(dist):
    items = [Cosmetic(i, f"Hat {i}", frozenset({"hat"}), ("Spy",)) for i in range(1, 17)]
    ids = "-".join(str(i) for i in range(1, 17))

    r = _client(dist, items).get(f"/b/1/spy/{ids}")

    assert scan_page(r.text).title == f"Spy loadout: Hat 1, Hat 2, Hat 3 and 13 more — {SITE}"


@pytest.mark.parametrize("path", ["/b/1/spy", "/b/1/spy/999999"])
def test_an_empty_build_is_titled_by_class(client, path):
    r = client.get(path)

    assert r.status_code == 200
    scan, meta = scan_page(r.text), _meta(r.text)
    assert scan.title == f"Spy loadout — {SITE}"
    assert scan.robots == "noindex"
    assert meta["og:image"] == f"{BASE}/og-image.png"


def test_without_images_titles_still_render(dist):
    r = _client(dist, images=False).get("/b/1/spy/1")

    assert _meta(r.text)["og:image"] == f"{BASE}/og-image.png"
    assert scan_page(r.text).title == f"Spy loadout: Spy Fedora — {SITE}"


class _InlineScan(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.inline_types: list[str | None] = []
        self.styles = 0

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if "style" in a:
            self.styles += 1
        if tag == "script" and not a.get("src"):
            self.inline_types.append(a.get("type"))


@pytest.mark.parametrize(
    "path",
    [
        "/",
        "/spy",
        "/item/1",
        "/item/4",
        "/item/999999",
        "/regions",
        "/region/hat",
        "/region/nope",
        "/b/1/spy/1-2",
        "/b/2/x",
    ],
)
def test_rendered_pages_run_no_inline_script(client, path):
    scan = _InlineScan()
    scan.feed(client.get(path).text)

    # The CSP has no 'unsafe-inline': only JSON-LD data blocks, which never run.
    assert all(t == "application/ld+json" for t in scan.inline_types)
    assert scan.styles == 0


def test_item_name_is_escaped_everywhere(dist):
    name = 'Hat "x" <b> \\1'
    r = _client(dist, [Cosmetic(1, name, frozenset({"hat"}), ("Spy",))]).get("/item/1")

    assert "<b>" not in r.text
    scan, meta = scan_page(r.text), _meta(r.text)
    assert scan.title == f"{name}: equip region and conflicts — {SITE}"
    assert meta["og:title"] == f"{name}: equip region and conflicts — {SITE}"
    assert _ld(r.text)[0]["name"] == name
    assert name in scan.root_text


def test_item_page_names_every_region_it_blocks(dist):
    catalog = CatalogService(
        [Cosmetic(1, "Full Mask", frozenset({"whole_head"}), ("Spy",))],
        {
            "whole_head": frozenset({"hat", "face", "glasses"}),
            "hat": frozenset({"whole_head"}),
        },
    )
    app = create_app(catalog, PricingService({}), frontend_dist=dist, public_base_url=BASE)

    r = TestClient(app).get("/item/1")

    sentence = "Can't be worn with other face, glasses, hat or whole_head cosmetics."
    assert sentence in _meta(r.text)["description"]
    assert sentence in scan_page(r.text).root_text


def test_item_page_quotes_valves_description_in_the_block_only(dist):
    text = "Smells of </div><script>alert(1)</script> victory."
    item = Cosmetic(1, "Hat", frozenset({"hat"}), ("Spy",), description=text)

    r = _client(dist, [item]).get("/item/1")

    assert "<script>alert" not in r.text
    scan = scan_page(r.text)
    assert text in scan.root_text
    assert "Smells of" not in _meta(r.text)["description"]
    assert "Smells of" not in _ld(r.text)[0]["description"]


# Pinned against the same cases in frontend/src/api.test.ts.
@pytest.mark.parametrize(
    ("currency", "value", "high", "expected"),
    [
        ("metal", 2, None, "2 ref"),
        ("metal", 2.5, None, "2.5 ref"),
        ("metal", 10, None, "10 ref"),
        ("keys", 20, None, "20 keys"),
        ("metal", 100, None, "100 ref"),
        ("metal", 2, 3, "2–3 ref"),
        ("metal", 2, 0, "2 ref"),
        ("usd", 1.5, None, "1.5 USD"),
        ("gold", 1, None, "1 gold"),
        ("metal", 0.125, None, "0.13 ref"),
        ("metal", 1.005, None, "1 ref"),
    ],
)
def test_format_price(currency, value, high, expected):
    assert format_price(Price(currency, value, high)) == expected


def _locs(body: bytes) -> list[str]:
    ns = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9"}
    return [loc.text or "" for loc in ET.fromstring(body).findall("s:url/s:loc", ns)]


def test_sitemap_lists_home_classes_regions_and_items(client):
    r = client.get("/sitemap.xml")

    assert r.status_code == 200
    assert r.headers["content-type"].startswith("application/xml")
    assert _locs(r.content) == [
        f"{BASE}/",
        *(f"{BASE}/{c.lower()}" for c in ALL_CLASSES),
        f"{BASE}/regions",
        f"{BASE}/region/hat",
        f"{BASE}/item/1-spy-fedora",
        f"{BASE}/item/2-pyro-hat",
        f"{BASE}/item/3-all-hat",
    ]


def test_sitemap_answers_head(client):
    r = client.head("/sitemap.xml")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("application/xml")


def test_every_sitemap_url_is_a_200_page(client):
    for loc in _locs(client.get("/sitemap.xml").content):
        r = client.get(loc.removeprefix(BASE))
        assert r.status_code == 200, loc
        assert r.headers["content-type"].startswith("text/html"), loc


def _disallowed() -> list[str]:
    robots = (FRONTEND / "public" / "robots.txt").read_text(encoding="utf-8")
    return [
        line.split(":", 1)[1].strip()
        for line in robots.splitlines()
        if line.lower().startswith("disallow:")
    ]


def test_robots_txt_blocks_no_sitemap_page(client):
    # Disallow rules are plain prefixes: a bare "/me" would also hide /medic.
    rules = _disallowed()
    assert rules
    for loc in _locs(client.get("/sitemap.xml").content):
        path = loc.removeprefix(BASE)
        assert not any(path.startswith(rule) for rule in rules), path


def test_no_public_base_url_means_no_sitemap_and_built_pages(dist):
    client = _client(dist, base=None)

    assert client.get("/sitemap.xml").status_code == 404
    for path in (
        "/",
        "/index.html",
        "/spy",
        "/item/1",
        "/regions",
        "/region/hat",
        "/b/1/spy/1",
    ):
        assert client.get(path).content == BUILT, path
