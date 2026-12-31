import { describe, expect, it } from "vitest";
import type { Cosmetic, EquipRegion } from "./api";
import { regionClass, regionItems, regionNote } from "./regions";

const region = (classes: Record<string, number>, extra: Partial<EquipRegion> = {}): EquipRegion => ({
  slug: "hat",
  label: "hat",
  total: 2,
  classes,
  blocks: [],
  summary: "",
  ...extra,
});

describe("regionClass", () => {
  it("keeps the current class when it can wear something there", () => {
    expect(regionClass(region({ Scout: 1, Spy: 1 }), "Spy")).toBe("Spy");
  });

  it("otherwise picks the first class in picker order", () => {
    expect(regionClass(region({ Sniper: 1, Soldier: 2 }), "Spy")).toBe("Soldier");
  });

  it("keeps the current class when none can", () => {
    expect(regionClass(region({}), "Spy")).toBe("Spy");
  });
});

describe("regionItems", () => {
  const item = (name: string, ...equip_regions: string[]) => ({ name, equip_regions }) as Cosmetic;

  it("finds a region's items by slug, sorted by name", () => {
    const items = [
      item("Zed", "whole_head"),
      item("Cap", "hat"),
      item("Alpha", "face", "whole_head"),
    ];
    expect(regionItems(items, "whole-head").map((c) => c.name)).toEqual(["Alpha", "Zed"]);
    expect(regionItems(items, "nope")).toEqual([]);
  });
});

describe("regionNote", () => {
  it("counts the items and names what else the region blocks", () => {
    expect(regionNote(region({}, { total: 840, blocks: ["whole-head"] }))).toBe(
      "840 cosmetics · also blocks whole head"
    );
    expect(regionNote(region({}, { total: 1, blocks: ["face", "glasses"] }))).toBe(
      "1 cosmetic · also blocks face, glasses"
    );
    expect(regionNote(region({}, { total: 3 }))).toBe("3 cosmetics");
  });
});
