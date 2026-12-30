"""Equip regions as pages: what uses each one, and what each rules out.

The region pages are described by the server (``pages.py``, for crawlers) and by React
(``GET /equip-regions``, for people). Both say the summaries written here, so the
sentences exist once.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass

from tf2_loadout.catalog import ALL_CLASSES, CatalogService
from tf2_loadout.conflicts import blocked_regions
from tf2_loadout.models import Cosmetic


def region_slug(name: str) -> str:
    """Mirrors regionSlug in frontend/src/routes.ts: ``whole-head``."""
    return name.lower().replace("_", "-")


def region_label(name: str) -> str:
    return name.replace("_", " ")


def or_list(words: Sequence[str]) -> str:
    return " or ".join(filter(None, (", ".join(words[:-1]), words[-1])))


def classes_phrase(classes: Sequence[str]) -> str | None:
    if not classes:
        return None
    if len(classes) == len(ALL_CLASSES):
        return "all classes"
    if len(classes) == 1:
        return classes[0]
    return f"{', '.join(classes[:-1])} and {classes[-1]}"


@dataclass(frozen=True)
class Region:
    name: str
    slug: str
    label: str
    items: tuple[Cosmetic, ...]
    # Only classes that can wear one, in ALL_CLASSES order, with how many they can.
    classes: tuple[tuple[str, int], ...]
    # Slugs of the other regions it can't be combined with.
    blocks: tuple[str, ...]
    summary: str


def region_summary(
    label: str, n: int, classes: Sequence[str], blocked_labels: Sequence[str]
) -> str:
    worn_by = classes_phrase(classes)
    if n == 1:
        rule = (
            f"It can't be worn with a {or_list(blocked_labels)} cosmetic."
            if blocked_labels
            else "Nothing else uses that region, so it never clashes over it."
        )
        return f"One TF2 cosmetic uses the {label} equip region, worn by {worn_by}. {rule}"
    also = f", and none of them with a {or_list(blocked_labels)} cosmetic" if blocked_labels else ""
    return (
        f"{n} TF2 cosmetics use the {label} equip region, worn by {worn_by}. "
        f"You can wear only one of them at a time{also}."
    )


def build_regions(catalog: CatalogService) -> dict[str, Region]:
    """Every region some class can wear an item in, by slug, the most used first."""
    by_name: dict[str, list[Cosmetic]] = {}
    for c in catalog.all():
        if c.used_by_classes:
            for name in c.equip_regions:
                by_name.setdefault(name, []).append(c)

    regions: list[Region] = []
    for name, items in by_name.items():
        counts = [(cls, sum(cls in c.used_by_classes for c in items)) for cls in ALL_CLASSES]
        classes = tuple((cls, n) for cls, n in counts if n)
        # A region the matrix lists but nothing uses has no page to link to.
        blocked = sorted(
            other
            for other in blocked_regions(frozenset({name}), catalog.conflict_matrix)
            if other != name and other in by_name
        )
        label = region_label(name)
        regions.append(
            Region(
                name=name,
                slug=region_slug(name),
                label=label,
                items=tuple(sorted(items, key=lambda c: (c.name.lower(), c.defindex))),
                classes=classes,
                blocks=tuple(region_slug(b) for b in blocked),
                summary=region_summary(
                    label,
                    len(items),
                    [cls for cls, _ in classes],
                    [region_label(b) for b in blocked],
                ),
            )
        )
    regions.sort(key=lambda r: (-len(r.items), r.label))
    return {r.slug: r for r in regions}


def _cross_clashes(regions: Mapping[str, Region]) -> Iterable[str]:
    """``face with glasses or whole head``, naming each clashing pair once."""
    for r in sorted(regions.values(), key=lambda r: r.label):
        later = sorted(regions[b].label for b in r.blocks if regions[b].label > r.label)
        if later:
            yield f"{r.label} with {or_list(later)}"


def regions_summary(regions: Mapping[str, Region]) -> str:
    text = (
        "An equip region is the part of a character that a TF2 cosmetic takes up, such as "
        "the hat or the glasses. Two cosmetics that share a region can't be worn together."
    )
    if clashes := "; ".join(_cross_clashes(regions)):
        text += f" Some different regions clash too: {clashes}."
    return text
