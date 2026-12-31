/** The region pages' rules, as pure functions. `RegionPage.tsx` only renders them. */
import type { Cosmetic, EquipRegion } from "./api";
import { CLASSES } from "./classes";
import { regionLabel, regionSlug } from "./routes";

/** The class a region page opens on: the current one if it can wear something there. */
export function regionClass(region: EquipRegion, current: string): string {
  if (region.classes[current]) return current;
  return CLASSES.find((c) => region.classes[c]) ?? current;
}

export function regionItems(items: readonly Cosmetic[], slug: string): Cosmetic[] {
  return items
    .filter((c) => c.equip_regions.some((r) => regionSlug(r) === slug))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function regionNote(region: EquipRegion): string {
  const count = `${region.total} cosmetic${region.total === 1 ? "" : "s"}`;
  if (region.blocks.length === 0) return count;
  return `${count} · also blocks ${region.blocks.map(regionLabel).join(", ")}`;
}
