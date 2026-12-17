"""Security headers and the CSP, wired through create_app.

Covers that every kind of response carries the headers (routes, errors, unhandled
500s, redirects, the chat stream), that HSTS needs https, and that the policy stays
strict. The index.html, stylesheet and catalog tests check the other side: that the
page, its CSS and the item icons only reach hosts the policy allows.
"""

from __future__ import annotations

import json
import re
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.models.test import TestModel

from tf2_loadout.agent import LoadoutAgentService, LoadoutDeps, build_agent
from tf2_loadout.api import CACHE_DIR, create_app
from tf2_loadout.auth import SignedInUser
from tf2_loadout.catalog import CatalogService
from tf2_loadout.models import Cosmetic
from tf2_loadout.pricing import PricingService
from tf2_loadout.security_headers import (
    CSP_DIRECTIVES,
    HSTS,
    HTTPS_SECURITY_HEADERS,
    SECURITY_HEADERS,
    SecurityHeaders,
)

LLM_HEADERS = {"X-LLM-Provider": "anthropic", "X-LLM-API-Key": "sk-test"}
FEDORA = Cosmetic(1, "Spy Fedora", frozenset({"hat"}), ("Spy",), "misc", "img1")


class _StubAuth:
    def __init__(self, avatar: str | None = None) -> None:
        self.avatar = avatar

    async def complete_login(self, params):
        return SignedInUser(steam_id="1", persona="Spy", avatar=self.avatar, profile_url=None)

    def login_url(self, state: str) -> str:
        return f"https://steamcommunity.com/openid/login?state={state}"


class _ExplodingCatalog(CatalogService):
    def get(self, defindex: int) -> Cosmetic | None:
        raise RuntimeError("boom")


def _app(**kwargs):
    return create_app(CatalogService([FEDORA]), PricingService({}), **kwargs)


def _assert_security_headers(headers, *, https: bool = False) -> None:
    for name, value in (HTTPS_SECURITY_HEADERS if https else SECURITY_HEADERS).items():
        assert headers.get(name) == value, name


@pytest.mark.parametrize(
    ("method", "path", "body", "expected_status"),
    [
        ("GET", "/healthz", None, 200),
        ("GET", "/cosmetics/1", None, 200),
        ("GET", "/cosmetics/999", None, 404),
        ("POST", "/chat", {"message": "hi"}, 503),  # no chat service
        ("POST", "/chat", {}, 422),
    ],
)
def test_every_response_carries_the_security_headers(method, path, body, expected_status):
    r = TestClient(_app()).request(method, path, json=body)
    assert r.status_code == expected_status
    _assert_security_headers(r.headers)


def test_hsts_and_upgrade_insecure_requests_are_sent_only_over_https():
    app = _app()
    plain = TestClient(app).get("/healthz").headers
    assert "strict-transport-security" not in plain
    assert "upgrade-insecure-requests" not in plain["content-security-policy"]

    r = TestClient(app, base_url="https://testserver").get("/healthz")
    assert r.headers["strict-transport-security"] == HSTS
    assert r.headers["content-security-policy"] == HTTPS_SECURITY_HEADERS["content-security-policy"]
    directives = [d.strip() for d in r.headers["content-security-policy"].split(";")]
    assert "upgrade-insecure-requests" in directives


def test_a_header_the_app_set_is_kept():
    async def raw_app(scope, receive, send):
        await send(
            {
                "type": "http.response.start",
                "status": 200,
                "headers": [(b"x-frame-options", b"SAMEORIGIN")],
            }
        )
        await send({"type": "http.response.body", "body": b"ok"})

    r = TestClient(SecurityHeaders(raw_app)).get("/")
    assert r.headers.get_list("x-frame-options") == ["SAMEORIGIN"]
    assert r.headers["content-security-policy"] == SECURITY_HEADERS["content-security-policy"]


def test_a_response_start_without_headers_still_gets_them():
    async def raw_app(scope, receive, send):
        await send({"type": "http.response.start", "status": 204})
        await send({"type": "http.response.body", "body": b""})

    r = TestClient(SecurityHeaders(raw_app)).get("/")
    assert r.status_code == 204
    _assert_security_headers(r.headers)


def test_the_steam_sign_in_redirect_carries_the_headers():
    client = TestClient(_app(auth=_StubAuth(), session_secret="s", https_only=False))
    r = client.get("/auth/steam/login", follow_redirects=False)
    assert r.status_code == 307
    assert r.headers["location"].startswith("https://steamcommunity.com/")
    _assert_security_headers(r.headers)


def test_a_session_avatar_is_served_from_an_allowed_host():
    """The cookie may hold whatever host Steam returned at sign-in (any session up to
    30 days old predates the pinning), so /auth/me pins it on the way out."""
    stored = "http://avatars.akamai.steamstatic.com/abc_full.jpg?t=1"
    client = TestClient(_app(auth=_StubAuth(stored), session_secret="s", https_only=False))
    login = client.get("/auth/steam/login", follow_redirects=False)
    state = login.headers["location"].split("state=", 1)[1]
    client.get(
        "/auth/steam/return",
        params={"state": state, "openid.mode": "id_res"},
        follow_redirects=False,
    )

    avatar = client.get("/auth/me").json()["avatar"]
    assert avatar == "https://avatars.steamstatic.com/abc_full.jpg?t=1"
    assert _source(avatar) in CSP_DIRECTIVES["img-src"]


def test_the_canonical_host_redirect_carries_the_headers():
    app = _app(public_base_url="https://tf2.yusufaf.dev")
    client = TestClient(app, base_url="https://tf2-loadout-af.fly.dev")
    r = client.get("/", follow_redirects=False)
    assert r.status_code == 301
    _assert_security_headers(r.headers, https=True)


def test_the_chat_stream_still_streams_under_the_headers():
    catalog = CatalogService([FEDORA])
    pricing = PricingService({})
    model = TestModel(
        custom_output_args={"message": "Try the fedora.", "suggested_defindexes": [1]}
    )
    chat = LoadoutAgentService(
        build_agent(None),
        LoadoutDeps(catalog=catalog, pricing=pricing, lore=None),
        model_factory=lambda llm: model,
    )
    client = TestClient(create_app(catalog, pricing, None, chat))

    r = client.post("/chat/stream", json={"message": "dress my Spy"}, headers=LLM_HEADERS)
    assert r.status_code == 200
    _assert_security_headers(r.headers)
    lines = [json.loads(line) for line in r.text.splitlines() if line.strip()]
    assert lines[-1]["kind"] == "final"


def test_the_policy_never_allows_inline_eval_or_wildcards():
    forbidden = {
        "'unsafe-inline'", "'unsafe-eval'", "'unsafe-hashes'", "*", "data:", "http:", "https:"
    }
    for name, sources in CSP_DIRECTIVES.items():
        assert not forbidden & set(sources), name
        for source in sources:
            assert source.startswith("'") or source.startswith("https://"), (name, source)
    assert CSP_DIRECTIVES["object-src"] == ("'none'",)
    assert CSP_DIRECTIVES["frame-ancestors"] == ("'none'",)
    assert CSP_DIRECTIVES["base-uri"] == ("'none'",)


def test_fonts_and_stylesheets_come_only_from_self():
    assert CSP_DIRECTIVES["style-src"] == ("'self'",)
    assert CSP_DIRECTIVES["font-src"] == ("'self'",)


def test_an_unhandled_500_carries_the_headers():
    """ServerErrorMiddleware sits outside everything add_middleware registers, so
    this only holds because create_app wraps the whole built stack."""
    app = create_app(_ExplodingCatalog([FEDORA]), PricingService({}))
    client = TestClient(app, base_url="https://testserver", raise_server_exceptions=False)
    r = client.get("/cosmetics/1")
    assert r.status_code == 500
    assert r.text == "Internal Server Error"
    _assert_security_headers(r.headers, https=True)


def _source(url: str) -> str:
    """The CSP source a URL needs: 'self' for a same-origin URL, else its origin.
    A protocol-relative URL is cross-origin too (https on the deployed page)."""
    parts = urlsplit(url)
    if parts.netloc:
        return f"{parts.scheme or 'https'}://{parts.netloc}"
    # data:, blob: and friends are scheme sources, which the policy never lists.
    return f"{parts.scheme}:" if parts.scheme else "'self'"


@pytest.mark.skipif(
    not all((CACHE_DIR / f).exists() for f in ("schema_items.json", "equip.json")),
    reason="no local catalog cache (rebuild with --live)",
)
def test_cached_catalog_images_are_allowed_by_img_src():
    catalog = CatalogService.from_cache(CACHE_DIR)
    origins = {_source(c.image_url) for c in catalog.all() if c.image_url}
    assert origins
    assert origins <= set(CSP_DIRECTIVES["img-src"])


FRONTEND = Path(__file__).resolve().parents[1] / "frontend"


# Which directive governs a <link rel=preload as=...>; anything else falls to default-src.
_PRELOAD_DIRECTIVES = {
    "script": "script-src",
    "style": "style-src",
    "font": "font-src",
    "image": "img-src",
    "fetch": "connect-src",
}


class _PageScan(HTMLParser):
    """Collects (directive, url) for every resource the page asks the browser to load."""

    def __init__(self) -> None:
        super().__init__()
        self.loads: list[tuple[str, str]] = []
        self.inline_scripts = 0
        self.styled_tags: list[str] = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if "style" in a:
            self.styled_tags.append(tag)
        if tag == "script":
            if "src" in a:
                self.loads.append(("script-src", a["src"] or ""))
            else:
                self.inline_scripts += 1
        elif tag == "img":
            self.loads.append(("img-src", a.get("src") or ""))
        elif tag == "link":
            rel = set((a.get("rel") or "").lower().split())
            href = a.get("href") or ""
            if "stylesheet" in rel:
                self.loads.append(("style-src", href))
            elif {"icon", "apple-touch-icon"} & rel:
                self.loads.append(("img-src", href))
            elif "modulepreload" in rel:
                self.loads.append(("script-src", href))
            elif {"preload", "prefetch", "manifest"} & rel:
                kind = (a.get("as") or "").lower()
                self.loads.append((_PRELOAD_DIRECTIVES.get(kind, "default-src"), href))


@pytest.mark.parametrize("page", ["index.html", "dist/index.html"])
def test_index_html_loads_only_allowlisted_origins(page):
    path = FRONTEND / page
    if not path.exists():
        pytest.skip(f"{page} not built")
    scan = _PageScan()
    scan.feed(path.read_text(encoding="utf-8"))

    assert any(directive == "script-src" for directive, _ in scan.loads)
    for directive, url in scan.loads:
        assert url, f"empty URL for {directive}"
        assert _source(url) in CSP_DIRECTIVES[directive], (directive, url)
    assert scan.inline_scripts == 0
    assert scan.styled_tags == []


def test_the_page_scan_catches_what_the_policy_would_block():
    scan = _PageScan()
    scan.feed(
        '<script src="//cdn.example.com/x.js"></script>'
        '<link rel="Stylesheet" href="https://cdn.example.com/x.css">'
        '<link rel="preload" as="font" href="https://fonts.gstatic.com/x.woff2">'
        '<link rel="stylesheet">'
        '<link rel="preload" as="fetch" href="https://analytics.yusufaf.dev/api/e">'
    )
    assert scan.loads == [
        ("script-src", "//cdn.example.com/x.js"),
        ("style-src", "https://cdn.example.com/x.css"),
        ("font-src", "https://fonts.gstatic.com/x.woff2"),
        ("style-src", ""),
        ("connect-src", "https://analytics.yusufaf.dev/api/e"),
    ]
    assert _source("data:image/png;base64,AAAA") == "data:"
    assert _source("//cdn.example.com/x.js") == "https://cdn.example.com"
    assert _source("https://fonts.gstatic.com/x.woff2") not in CSP_DIRECTIVES["font-src"]


_CSS_URL = re.compile(r"""url\(\s*['"]?([^'")\s]+)""")
_CSS_IMPORT = re.compile(r"""@import\s+['"]([^'"]+)['"]""")
_FONT_FACE = re.compile(r"@font-face\s*\{([^}]*)\}")


def _css_refs(text: str) -> list[str]:
    """Every url(...) target, then every quoted @import target, in a stylesheet."""
    return _CSS_URL.findall(text) + _CSS_IMPORT.findall(text)


def _font_faces(text: str) -> list[dict[str, str]]:
    """The declarations of each @font-face, tolerant of minified and pretty CSS."""
    faces = []
    for match in _FONT_FACE.finditer(text):
        face = {}
        for declaration in match.group(1).split(";"):
            if not declaration.strip():
                continue
            prop, _, value = declaration.partition(":")
            face[prop.strip().lower()] = value.strip()
        if "font-family" in face:
            face["font-family"] = face["font-family"].strip("'\"")
        # A minifier may write either keyword for the numeric weight.
        weight = face.get("font-weight")
        face["font-weight"] = {"normal": "400", "bold": "700"}.get(weight, weight)
        faces.append(face)
    return faces


def _built_css() -> list[Path]:
    css = sorted((FRONTEND / "dist" / "assets").glob("*.css"))
    if not css:
        pytest.skip("dist not built")
    return css


def test_the_css_scan_finds_urls_and_imports():
    css = (
        '@import "https://x.example/a.css";'
        "a{src:url(/assets/a.woff2) format(\"woff2\"),url('./b.woff')}"
    )
    assert _css_refs(css) == ["/assets/a.woff2", "./b.woff", "https://x.example/a.css"]


def test_the_font_face_scan_reads_family_weight_and_display():
    css = (
        "@font-face{font-family:Oswald;font-weight:bold;font-display:swap;src:url(/a.woff2)}"
        "@font-face {\n  font-family: 'Inter';\n  font-weight: 400;\n}"
    )
    assert [
        (f["font-family"], f["font-weight"], f.get("font-display")) for f in _font_faces(css)
    ] == [("Oswald", "700", "swap"), ("Inter", "400", None)]


def test_source_stylesheets_load_only_same_origin():
    for path in FRONTEND.glob("src/**/*.css"):
        for ref in _css_refs(path.read_text(encoding="utf-8")):
            assert _source(ref) == "'self'", (path.name, ref)


def test_built_stylesheets_self_host_the_fonts():
    refs = [ref for path in _built_css() for ref in _css_refs(path.read_text(encoding="utf-8"))]
    for ref in refs:
        assert _source(ref) == "'self'", ref
    assert any(ref.endswith(".woff2") for ref in refs), "no fonts in dist: rebuild the frontend"


def test_built_font_faces_are_the_design_weights_with_swap():
    faces = [f for path in _built_css() for f in _font_faces(path.read_text(encoding="utf-8"))]
    assert faces, "no @font-face in dist: rebuild the frontend"
    assert all(f.get("font-display") == "swap" for f in faces)
    # DESIGN.md's Typography weights: importing another one means updating DESIGN.md too.
    assert {(f["font-family"], f["font-weight"]) for f in faces} == {
        ("Oswald", "500"),
        ("Oswald", "600"),
        ("Oswald", "700"),
        ("Inter", "400"),
        ("Inter", "500"),
        ("Inter", "600"),
    }


def test_built_fonts_are_served_with_a_font_type():
    fonts = sorted((FRONTEND / "dist" / "assets").glob("*.woff2"))
    if not fonts:
        pytest.skip("dist not built")
    r = TestClient(_app(frontend_dist=FRONTEND / "dist")).get(f"/assets/{fonts[0].name}")
    assert r.status_code == 200
    assert r.headers["content-type"] == "font/woff2"
