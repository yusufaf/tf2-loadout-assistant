import { describe, expect, it } from "vitest";
import type { Cosmetic, CosmeticDetail } from "./api";
import type { ConflictMatrix } from "./conflicts";
import {
  conflictSentence,
  emptyPairsNote,
  isPlainClick,
  loadFor,
  pairings,
  priceAge,
  trayClashes,
  type ItemLoad,
} from "./itemDetail";

const MATRIX: ConflictMatrix = { whole_head: ["hat"], hat: ["whole_head"] };

const item = (defindex: number, name: string, ...equip_regions: string[]) =>
  ({ defindex, name, equip_regions }) as Cosmetic;

const FEDORA = item(1, "Fedora", "hat");
const MASK = item(2, "Mask", "whole_head");
const BOOTS = item(3, "Boots", "feet");
const CAP = item(4, "Cap", "hat");
const ALL = [FEDORA, MASK, BOOTS, CAP];

describe("pairings", () => {
  it("lists only the clashes, by name, until something is typed", () => {
    expect(pairings(FEDORA, ALL, MATRIX, "")).toEqual([
      { item: CAP, regions: ["hat"] },
      { item: MASK, regions: ["hat", "whole_head"] },
    ]);
    expect(pairings(FEDORA, ALL, MATRIX, "  ")).toHaveLength(2);
  });

  it("answers for every name match, clashes first", () => {
    const beanie = item(5, "A Bootleg Beanie", "hat");
    expect(pairings(FEDORA, [...ALL, beanie], MATRIX, " BOOT ")).toEqual([
      { item: beanie, regions: ["hat"] },
      { item: BOOTS, regions: [] },
    ]);
  });

  it("leaves out the item itself but not another one with its name", () => {
    const twin = item(9, "Fedora", "hat");
    expect(pairings(FEDORA, [FEDORA, twin], MATRIX, "")).toEqual([
      { item: twin, regions: ["hat"] },
    ]);
  });

  it("is empty when nothing matches", () => {
    expect(pairings(FEDORA, ALL, MATRIX, "zzz")).toEqual([]);
    expect(pairings(BOOTS, ALL, MATRIX, "")).toEqual([]);
  });
});

describe("emptyPairsNote", () => {
  it("claims no clashes only when nothing was typed", () => {
    expect(emptyPairsNote(" ", "Spy", "Fedora")).toBe("Nothing else the Spy can wear clashes with it.");
    expect(emptyPairsNote("zzz", "Spy", "Fedora")).toBe("No Spy cosmetic matches that name.");
  });

  it("says so when the only match is the item itself", () => {
    expect(emptyPairsNote(" fedora", "Spy", "Fedora")).toBe(
      "That's this item. No other Spy cosmetic matches that name."
    );
  });
});

describe("trayClashes", () => {
  it("names the equipped items it clashes with, never itself", () => {
    expect(trayClashes(FEDORA, [FEDORA, BOOTS, MASK], MATRIX)).toEqual([
      { item: MASK, regions: ["hat", "whole_head"] },
    ]);
    expect(trayClashes(FEDORA, [BOOTS], MATRIX)).toEqual([]);
  });
});

describe("conflictSentence", () => {
  // Pinned against test_item_page_names_every_region_it_blocks in tests/test_pages.py.
  it("spells the blocked regions as the server does", () => {
    expect(conflictSentence(["feet"], MATRIX)).toBe("Can't be worn with other feet cosmetics.");
    expect(conflictSentence(["hat"], MATRIX)).toBe(
      "Can't be worn with other hat or whole_head cosmetics."
    );
    expect(conflictSentence(["whole_head"], { whole_head: ["hat", "face", "glasses"] })).toBe(
      "Can't be worn with other face, glasses, hat or whole_head cosmetics."
    );
  });
});

describe("priceAge", () => {
  const DAY = 86_400;
  const NOW = 1_800_000_000;
  it.each([
    [-1, "today"],
    [0, "today"],
    [1, "1 day ago"],
    [2, "2 days ago"],
    [29, "29 days ago"],
    [30, "1 month ago"],
    [59, "1 month ago"],
    [60, "2 months ago"],
    [359, "11 months ago"],
    [360, "1 year ago"],
    [364, "1 year ago"],
    [729, "1 year ago"],
    [730, "2 years ago"],
  ])("%i days", (days, text) => {
    expect(priceAge(NOW - days * DAY, NOW * 1000)).toBe(text);
  });

  it("reads backpack.tf's unix seconds", () => {
    expect(priceAge(1_795_267_390, Date.UTC(2026, 11, 30))).toBe("1 month ago");
  });
});

describe("isPlainClick", () => {
  const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };

  it("leaves modified and middle clicks to the browser", () => {
    expect(isPlainClick(click)).toBe(true);
    expect(isPlainClick({ ...click, button: 1 })).toBe(false);
    for (const key of ["metaKey", "ctrlKey", "shiftKey", "altKey"]) {
      expect(isPlainClick({ ...click, [key]: true })).toBe(false);
    }
  });
});

describe("loadFor", () => {
  const ready: ItemLoad = { kind: "ready", defindex: 1, item: FEDORA as CosmeticDetail };

  it("keeps a load for the page's own item", () => {
    expect(loadFor(ready, 1)).toBe(ready);
  });

  it("never shows another item's load", () => {
    const loading = { kind: "loading", defindex: 2, item: null };
    expect(loadFor(ready, 2)).toEqual(loading);
    expect(loadFor(null, 2)).toEqual(loading);
  });
});
