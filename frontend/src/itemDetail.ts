/**
 * The item page's rules, as pure functions: what clashes with the item, how old its price
 * is, and which lookup the page is showing. `ItemPage.tsx` only renders them.
 */
import type { Cosmetic, CosmeticDetail } from "./api";
import { blockedRegions, clashingRegions, type ConflictMatrix } from "./conflicts";

/** `item` on `loading` and `failed` is the copy the page was opened with from the bench,
 * so it can render before (or without) the lookup; null when opened by URL. */
export type ItemLoad =
  | { kind: "loading"; defindex: number; item: Cosmetic | null }
  | { kind: "ready"; defindex: number; item: CosmeticDetail }
  | { kind: "missing"; defindex: number }
  | { kind: "failed"; defindex: number; item: Cosmetic | null };

/** The page's own load: one still held for another item reads as loading. */
export function loadFor(load: ItemLoad | null, defindex: number): ItemLoad {
  return load?.defindex === defindex ? load : { kind: "loading", defindex, item: null };
}

export interface Pairing {
  item: Cosmetic;
  /** The regions they clash over; empty when both can be worn together. */
  regions: string[];
}

/** Most items clash with ~300 others in their class, so the list starts cut to this. */
export const PAIRS_SHOWN = 24;

/** What `item` can and can't be worn with: every clash while `text` is blank, else a
 * verdict on each name that matches. Clashes first, then by name. */
export function pairings(
  item: Cosmetic,
  others: readonly Cosmetic[],
  matrix: ConflictMatrix,
  text: string
): Pairing[] {
  const needle = text.trim().toLowerCase();
  return others
    .filter((o) => o.defindex !== item.defindex && o.name.toLowerCase().includes(needle))
    .map((o) => ({
      item: o,
      regions: clashingRegions(item.equip_regions, o.equip_regions, matrix),
    }))
    .filter((p) => needle !== "" || p.regions.length > 0)
    .sort(
      (a, b) =>
        Number(b.regions.length > 0) - Number(a.regions.length > 0) ||
        a.item.name.localeCompare(b.item.name)
    );
}

export function emptyPairsNote(text: string, cls: string, itemName: string): string {
  const needle = text.trim().toLowerCase();
  if (needle === "") return `Nothing else the ${cls} can wear clashes with it.`;
  return itemName.toLowerCase().includes(needle)
    ? `That's this item. No other ${cls} cosmetic matches that name.`
    : `No ${cls} cosmetic matches that name.`;
}

/** The equipped items `item` can't be worn with. */
export function trayClashes(
  item: Cosmetic,
  loadout: readonly Cosmetic[],
  matrix: ConflictMatrix
): Pairing[] {
  return pairings(item, loadout, matrix, "");
}

function orList(words: string[]): string {
  if (words.length < 2) return words.join("");
  return `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}`;
}

/** Mirrors the sentence `SitePages._item` writes in src/tf2_loadout/pages.py. */
export function conflictSentence(regions: string[], matrix: ConflictMatrix): string {
  return `Can't be worn with other ${orList(blockedRegions(regions, matrix))} cosmetics.`;
}

const DAY_MS = 86_400_000;

function ago(n: number, unit: string): string {
  return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}

/** How long ago a price changed, from backpack.tf's unix seconds. Months are 30 days. */
export function priceAge(lastUpdateSeconds: number, nowMs: number): string {
  const days = Math.floor((nowMs - lastUpdateSeconds * 1000) / DAY_MS);
  if (days < 1) return "today";
  if (days < 30) return ago(days, "day");
  if (days < 360) return ago(Math.floor(days / 30), "month");
  return ago(Math.max(1, Math.floor(days / 365)), "year");
}

/** Whether a link click is the app's to handle. Any other (new tab, download) is the
 * browser's. */
export function isPlainClick(e: {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}
