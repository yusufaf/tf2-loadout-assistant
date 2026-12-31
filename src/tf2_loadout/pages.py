"""What each route's server-rendered ``index.html`` says, and the sitemap.

The app renders in the browser, but crawlers that don't run JavaScript and link
unfurlers (Discord, Slack, Facebook) read only the HTML. So ``SpaFiles`` rewrites
``index.html`` per route with the ``Page`` built here: a title, a description, a
canonical URL, JSON-LD and a small block inside ``#root`` that React's first commit
clears. React describes the same page, so the block stays deliberately small (a
heading, a sentence, a few links): every extra line is copy kept in two places.

Every URL is built from ``PUBLIC_BASE_URL``, never the request, and ``create_app``
builds no ``SitePages`` without it, so a dev or test app serves the page as built.
"""

from __future__ import annotations

import html
import xml.sax.saxutils
from collections.abc import Iterable, Mapping, Sequence
from decimal import ROUND_HALF_UP, Decimal

from tf2_loadout.catalog import ALL_CLASSES, CatalogService
from tf2_loadout.conflicts import blocked_regions
from tf2_loadout.models import Cosmetic, Price
from tf2_loadout.pricing import PricingService
from tf2_loadout.regions import Region, classes_phrase, or_list, region_slug, regions_summary
from tf2_loadout.share_link import (
    SharedBuild,
    drawable,
    encode_build,
    known_ids,
)
from tf2_loadout.spa import (
    BUILD_PREFIX,
    CLASS_PATHS,
    ITEM_PATH,
    REGION_PATH,
    REGIONS_PATH,
    SITE_NAME,
    Page,
    class_path,
    item_path,
    region_path,
)

# The class a fresh item URL opens on (routes.ts's DEFAULT_CLASS).
DEFAULT_CLASS = "Spy"
SITE_IMAGE = "/og-image.png"
_TITLE_NAMES = 3
# A region page's block links this many of its items; the rest are in the sitemap.
REGION_ITEMS_SHOWN = 24

_CURRENCY_LABEL = {"metal": "ref", "keys": "keys", "key": "key", "hat": "hat", "usd": "USD"}


def _num(v: float) -> str:
    # JS toFixed(2) rounds the exact double half up; quantize on Decimal(v) does too.
    # Never Decimal.normalize(): it prints 10 as "1E+1".
    s = f"{Decimal(v).quantize(Decimal('0.01'), ROUND_HALF_UP):f}"
    return s.rstrip("0").rstrip(".") if "." in s else s


def format_price(p: Price) -> str:
    """Mirrors formatPrice in frontend/src/api.ts."""
    unit = _CURRENCY_LABEL.get(p.currency, p.currency)
    if p.value_high:
        return f"{_num(p.value)}–{_num(p.value_high)} {unit}"
    return f"{_num(p.value)} {unit}"


def class_title(cls: str) -> str:
    """Pinned against classTitle in frontend/src/routes.ts."""
    return f"{cls} cosmetics — {SITE_NAME}"


def item_title(name: str) -> str:
    """Pinned against itemTitle in frontend/src/routes.ts."""
    return f"{name}: equip region and conflicts — {SITE_NAME}"


# Pinned against REGIONS_TITLE in frontend/src/routes.ts.
REGIONS_TITLE = f"TF2 equip regions and which cosmetics conflict — {SITE_NAME}"


def region_title(label: str) -> str:
    """Pinned against regionTitle in frontend/src/routes.ts."""
    return f"TF2 {label} equip region: cosmetics and conflicts — {SITE_NAME}"


def _wearers(c: Cosmetic) -> list[str]:
    return [cls for cls in ALL_CLASSES if cls in c.used_by_classes]


def item_class(c: Cosmetic) -> str | None:
    """Mirrors ``itemClass(item, DEFAULT_CLASS)`` in routes.ts, the class an item URL
    opens on, so the preview picture is headed with the bench's class."""
    if DEFAULT_CLASS in c.used_by_classes:
        return DEFAULT_CLASS
    wearers = _wearers(c)
    return wearers[0] if wearers else None


def _e(text: str) -> str:
    return html.escape(text, quote=True)


def _nav(links: Iterable[tuple[str, str]]) -> str:
    items = "".join(f'<li><a href="{_e(path)}">{_e(text)}</a></li>' for path, text in links)
    return f"<nav><ul>{items}</ul></nav>" if items else ""


def _class_nav(classes: Sequence[str]) -> str:
    return _nav((class_path(c), c) for c in classes)


_REGIONS_NAV = _nav([(REGIONS_PATH, "Equip regions")])


def _block(heading: str, text: str, extra: str = "") -> str:
    return f'<div class="crawl"><h1>{_e(heading)}</h1><p>{_e(text)}</p>{extra}</div>'


class SitePages:
    def __init__(
        self,
        catalog: CatalogService,
        pricing: PricingService,
        regions: Mapping[str, Region],
        origin: str,
        draws_images: bool,
    ) -> None:
        self.catalog = catalog
        self.pricing = pricing
        self.regions = regions
        self.origin = origin
        self.draws_images = draws_images
        self._site = {
            "@type": "WebSite",
            "name": SITE_NAME,
            "url": f"{origin}/",
        }

    def page(self, path: str) -> Page | None:
        if path == "/":
            return self._home()
        if path in CLASS_PATHS:
            return self._class(next(c for c in ALL_CLASSES if class_path(c) == path))
        if m := ITEM_PATH.fullmatch(path):
            c = self.catalog.get(int(m[1]))
            return self._item(c) if c is not None else self._generic()
        if path == REGIONS_PATH:
            return self._region_index()
        if m := REGION_PATH.fullmatch(path):
            region = self.regions.get(m[1])
            return self._region(region) if region is not None else self._generic()
        if path.startswith(BUILD_PREFIX) and len(path) > len(BUILD_PREFIX):
            return self._build(path.removeprefix(BUILD_PREFIX))
        return None

    def _image(self) -> str:
        return f"{self.origin}{SITE_IMAGE}"

    def _generic(self) -> Page:
        """A page the catalog can't describe: only the origin is rewritten."""
        return Page(url=f"{self.origin}/", image=self._image())

    def _home(self) -> Page:
        return Page(
            url=f"{self.origin}/",
            image=self._image(),
            json_ld=({"@context": "https://schema.org", **self._site},),
            body=_block(
                SITE_NAME,
                "Browse every TF2 cosmetic a class can wear, try on a loadout, catch "
                "equip-region conflicts and see backpack.tf price estimates.",
                _class_nav(ALL_CLASSES) + _REGIONS_NAV,
            ),
        )

    def _class(self, cls: str) -> Page:
        title = class_title(cls)
        n = len(self.catalog.for_class(cls))
        description = (
            f"Browse the {n} TF2 cosmetics the {cls} can wear: try on a loadout, catch "
            "equip-region conflicts, and see backpack.tf price estimates."
        )
        return self._collection(
            class_path(cls),
            title,
            description,
            _block(f"{cls} cosmetics", description, _class_nav(ALL_CLASSES) + _REGIONS_NAV),
        )

    def _collection(self, path: str, title: str, description: str, body: str) -> Page:
        """A page that lists cosmetics, or lists the pages that do."""
        url = f"{self.origin}{path}"
        return Page(
            url=url,
            image=self._image(),
            title=title,
            description=description,
            json_ld=(
                {
                    "@context": "https://schema.org",
                    "@type": "CollectionPage",
                    "name": title,
                    "description": description,
                    "url": url,
                    "isPartOf": self._site,
                },
            ),
            body=body,
        )

    def _region_index(self) -> Page:
        description = regions_summary(self.regions)
        nav = _nav((region_path(r.slug), r.label) for r in self.regions.values())
        return self._collection(
            REGIONS_PATH,
            REGIONS_TITLE,
            description,
            _block("TF2 equip regions", description, nav),
        )

    def _region(self, r: Region) -> Page:
        links = [(REGIONS_PATH, "All equip regions")]
        links += [(region_path(b), f"{self.regions[b].label} equip region") for b in r.blocks]
        links += [(item_path(c), c.name) for c in r.items[:REGION_ITEMS_SHOWN]]
        links += [(class_path(cls), f"{cls} cosmetics") for cls, _ in r.classes]
        return self._collection(
            region_path(r.slug),
            region_title(r.label),
            r.summary,
            _block(f"{r.label} equip region", r.summary, _nav(links)),
        )

    def _item(self, c: Cosmetic) -> Page:
        wearers = _wearers(c)
        phrase = classes_phrase(wearers)
        for_whom = f" for {phrase}" if phrase else ""
        blocked = sorted(blocked_regions(c.equip_regions, self.catalog.conflict_matrix))
        description = (
            f"{c.name}: a TF2 cosmetic{for_whom}. "
            f"Equip regions: {', '.join(sorted(c.equip_regions))}. "
            f"Can't be worn with other {or_list(blocked)} cosmetics."
        )
        if c.paintable:
            description += " Paintable."
        if (price := self.pricing.get(c.defindex)) is not None:
            description += f" Price estimate: {format_price(price)} on backpack.tf."
        description += " Try it on and check it against your loadout."
        url = f"{self.origin}{item_path(c)}"
        image, alt = self._image(), None
        if self.draws_images and (cls := item_class(c)) is not None:
            image = f"{self.origin}/og/b/{encode_build(SharedBuild(cls, (c.defindex,)))}.png"
            alt = f"{c.name}, a TF2 cosmetic{for_whom}"
        ld: dict[str, object] = {
            "@context": "https://schema.org",
            "@type": "ItemPage",
            "name": c.name,
            "description": description,
            "url": url,
            "isPartOf": self._site,
        }
        if icon := c.image_url_large or c.image_url:
            ld["image"] = icon
        extra = f"<p>{_e(c.description)}</p>" if c.description else ""
        slugs = [region_slug(name) for name in sorted(c.equip_regions)]
        extra += _nav(
            (region_path(s), f"{self.regions[s].label} equip region")
            for s in slugs
            if s in self.regions
        )
        extra += _class_nav(wearers)
        return Page(
            url=url,
            image=image,
            title=item_title(c.name),
            description=description,
            image_alt=alt,
            json_ld=(ld,),
            body=_block(c.name, description, extra),
        )

    def _build(self, payload: str) -> Page:
        shared = known_ids(payload, self.catalog)
        if shared is None:
            # No noindex here: with the canonical pointing home, it could be read as
            # applying to the home page itself.
            return self._generic()
        cls = shared.cls
        items = [c for d in shared.defindexes if (c := self.catalog.get(d)) is not None]
        names = [c.name for c in items]
        if names:
            shown = ", ".join(names[:_TITLE_NAMES])
            more = len(names) - _TITLE_NAMES
            title = f"{cls} loadout: {shown}{f' and {more} more' if more > 0 else ''} — {SITE_NAME}"
            description = f"A shared TF2 {cls} loadout: {', '.join(names)}."
        else:
            title = f"{cls} loadout — {SITE_NAME}"
            description = f"A shared TF2 {cls} loadout."
        description += " Open it to try it on, check equip conflicts and see price estimates."
        image, alt = self._image(), None
        found = drawable(shared, self.catalog) if self.draws_images else None
        if found is not None:
            build, drawn = found
            image = f"{self.origin}/og/b/{encode_build(build)}.png"
            alt = f"{build.cls} loadout: {', '.join(d.name for d in drawn)}"
        links = "".join(f'<li><a href="{item_path(c)}">{_e(c.name)}</a></li>' for c in items)
        return Page(
            url=f"{self.origin}/b/{encode_build(shared)}",
            image=image,
            title=title,
            description=description,
            image_alt=alt,
            # Share links can name any mix of items: endless thin pages, none in the
            # sitemap. Unfurlers ignore robots, so the preview card still works.
            robots="noindex",
            body=_block(f"{cls} loadout", description, f"<ul>{links}</ul>" if links else ""),
        )

    def sitemap_paths(self) -> list[str]:
        """Every indexable path. Themed-loadout pages (#39) join here."""
        paths = ["/", *(class_path(c) for c in ALL_CLASSES), REGIONS_PATH]
        paths += [region_path(slug) for slug in self.regions]
        # An item no class can wear is listed by no class browser. The catalog has none
        # today; an explicit empty used_by_classes would make one.
        items = sorted(
            (c for c in self.catalog.all() if c.used_by_classes), key=lambda c: c.defindex
        )
        paths += [item_path(c) for c in items]
        return paths

    def sitemap_xml(self) -> bytes:
        locs = "".join(
            f"<url><loc>{xml.sax.saxutils.escape(self.origin + p)}</loc></url>"
            for p in self.sitemap_paths()
        )
        return (
            '<?xml version="1.0" encoding="UTF-8"?>'
            f'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{locs}</urlset>'
        ).encode("utf-8")
