"""Equip regions as pages: grouping, what each blocks, and the sentences about them."""

from __future__ import annotations

from pathlib import Path

import pytest

from tf2_loadout.catalog import ALL_CLASSES, CatalogService
from tf2_loadout.models import Cosmetic
from tf2_loadout.regions import (
    build_regions,
    region_label,
    region_slug,
    region_summary,
    regions_summary,
)
from tf2_loadout.spa import REGION_PATH, region_path

CACHE = Path(__file__).parent.parent / ".cache"

EXPLAINER = (
    "An equip region is the part of a character that a TF2 cosmetic takes up, such as the "
    "hat or the glasses. Two cosmetics that share a region can't be worn together."
)


def _item(defindex: int, name: str, regions: set[str], classes=("Spy",)) -> Cosmetic:
    return Cosmetic(defindex, name, frozenset(regions), tuple(classes))


def test_slug_and_label():
    assert region_slug("whole_head") == "whole-head"
    assert region_label("whole_head") == "whole head"


def test_groups_items_by_region_with_counts_per_class():
    regions = build_regions(
        CatalogService(
            [
                _item(3, "beta", {"hat"}, ("Pyro", "Scout")),
                _item(2, "Alpha", {"hat"}, ("Scout",)),
                _item(1, "Alpha", {"hat", "face"}, ("Spy",)),
            ]
        )
    )

    assert [c.defindex for c in regions["hat"].items] == [1, 2, 3]
    assert [c.defindex for c in regions["face"].items] == [1]
    assert regions["hat"].classes == (("Scout", 2), ("Pyro", 1), ("Spy", 1))


def test_an_all_class_item_counts_for_every_class():
    regions = build_regions(CatalogService([_item(1, "All", {"hat"}, ALL_CLASSES)]))

    assert regions["hat"].classes == tuple((c, 1) for c in ALL_CLASSES)


def test_an_item_no_class_can_wear_is_left_out():
    assert build_regions(CatalogService([_item(1, "Nobody", {"hat"}, ())])) == {}


def test_ordered_by_item_count_then_label():
    regions = build_regions(
        CatalogService(
            [_item(1, "A", {"hat"}), _item(2, "B", {"hat"}), _item(3, "C", {"shirt", "back"})]
        )
    )

    assert list(regions) == ["hat", "back", "shirt"]


def test_blocks_read_the_matrix_both_ways_and_skip_unused_regions():
    regions = build_regions(
        CatalogService(
            [_item(1, "Mask", {"whole_head"}), _item(2, "Hat", {"hat"})],
            # Listed one way only, and "face" holds no item, so it has no page.
            {"whole_head": frozenset({"hat", "face"})},
        )
    )

    assert regions["whole-head"].blocks == ("hat",)
    assert regions["hat"].blocks == ("whole-head",)


@pytest.mark.parametrize(
    ("n", "blocked", "expected"),
    [
        (
            2,
            [],
            "2 TF2 cosmetics use the hat equip region, worn by Scout and Spy. "
            "You can wear only one of them at a time.",
        ),
        (
            2,
            ["face", "whole head"],
            "2 TF2 cosmetics use the hat equip region, worn by Scout and Spy. You can wear "
            "only one of them at a time, and none of them with a face or whole head cosmetic.",
        ),
        (
            1,
            [],
            "One TF2 cosmetic uses the hat equip region, worn by Scout and Spy. "
            "Nothing else uses that region, so it never clashes over it.",
        ),
        (
            1,
            ["face"],
            "One TF2 cosmetic uses the hat equip region, worn by Scout and Spy. "
            "It can't be worn with a face cosmetic.",
        ),
    ],
)
def test_region_summary(n, blocked, expected):
    assert region_summary("hat", n, ["Scout", "Spy"], blocked) == expected


def test_regions_summary_names_each_cross_region_clash_once():
    names = ["face", "glasses", "hat", "whole_head"]
    regions = build_regions(
        CatalogService(
            [_item(i, n, {n}) for i, n in enumerate(names, 1)],
            {
                "face": frozenset({"glasses", "whole_head"}),
                "glasses": frozenset({"face"}),
                "whole_head": frozenset({"face", "hat"}),
            },
        )
    )

    assert regions_summary(regions) == (
        f"{EXPLAINER} Some different regions clash too: "
        "face with glasses or whole head; hat with whole head."
    )


def test_regions_summary_without_cross_region_clashes():
    regions = build_regions(CatalogService([_item(1, "Hat", {"hat"})]))

    assert regions_summary(regions) == EXPLAINER


@pytest.mark.skipif(not (CACHE / "equip.json").exists(), reason="no local catalog cache")
def test_every_real_region_has_its_own_url():
    catalog = CatalogService.from_cache(CACHE)
    regions = build_regions(catalog)

    names = {r for c in catalog.all() if c.used_by_classes for r in c.equip_regions}
    assert len(regions) == len(names)  # no two names share a slug
    for slug in regions:
        assert REGION_PATH.fullmatch(region_path(slug)), slug
