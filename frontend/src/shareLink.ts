/**
 * What follows /b/ in a share link: the whole loadout, so nothing is stored.
 *
 *   payload = "1/" class [ "/" item *( "-" item ) ]
 *   class   = lowercase class slug (classSlug)
 *   item    = defindex *( "." slot )        defindex = [1-9][0-9]{0,9}
 *   slot    = [a-z][0-9]{1,10}              p<paint can defindex>, e<unusual effect id>
 *
 * e.g. 1/spy/55.p5027.e45-223. Slots are read past today (#43 and #44 will use them). An
 * unknown tag in the slot shape above is ignored, so adding one needs no new version;
 * any other shape makes the link read as broken. Bump the version when a reader of this
 * grammar would get the class or the items wrong. A payload with no "/" is the older
 * base64url JSON, which never contains one.
 *
 * src/tf2_loadout/share_link.py mirrors this reader for the server's loadout image, and
 * tests/test_share_link.py mirrors shareLink.test.ts.
 */
import type { Cosmetic } from "./api";
import { CLASSES } from "./classes";
import { MAX_EQUIPPED } from "./conflicts";
import { buildPath, classSlug } from "./routes";

const ITEM = /^([1-9][0-9]{0,9})(?:\.[a-z][0-9]{1,10})*$/;

interface SharePayload {
  c: string; // class
  d: number[]; // defindexes
}

function fromUrlSafe(s: string): string {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const pad = b64.length % 4 ? "=".repeat(4 - (b64.length % 4)) : "";
  return b64 + pad;
}

// Encode only class + defindexes — keeps URLs short; the recipient fetches fresh
// item data (prices/images) from the API on load.
export function encodeLoadout(cls: string, items: Cosmetic[]): string {
  // A saved loadout's class can be any string: escaped, an odd one can't name another path.
  const head = `1/${encodeURIComponent(classSlug(cls))}`;
  return items.length ? `${head}/${items.map((i) => i.defindex).join("-")}` : head;
}

export interface SharedBuild {
  cls: string;
  defindexes: number[];
}

// The class rides into every chat prompt, and the list drives one fetch per item: a
// crafted link must not be able to set either to something unbounded.
export function decodeLoadout(payload: string): SharedBuild | null {
  return payload.includes("/") ? decodePath(payload) : decodeLegacy(payload);
}

function benchIds(ids: number[]): number[] {
  return [...new Set(ids)].slice(0, MAX_EQUIPPED);
}

function decodePath(payload: string): SharedBuild | null {
  const [version, slug, list, ...extra] = payload.split("/");
  if (version !== "1" || extra.length) return null;
  const cls = CLASSES.find((c) => classSlug(c) === slug);
  if (!cls) return null;
  const ids: number[] = [];
  for (const token of list === undefined ? [] : list.split("-")) {
    const m = ITEM.exec(token);
    if (!m) return null;
    ids.push(Number(m[1]));
  }
  return { cls, defindexes: benchIds(ids) };
}

function decodeLegacy(param: string): SharedBuild | null {
  try {
    const json = atob(fromUrlSafe(param));
    const parsed = JSON.parse(json) as Partial<SharePayload>;
    if (typeof parsed.c !== "string" || !Array.isArray(parsed.d)) return null;
    if (!CLASSES.includes(parsed.c)) return null;
    const ids = parsed.d.filter((n) => Number.isSafeInteger(n) && n > 0);
    return { cls: parsed.c, defindexes: benchIds(ids) };
  } catch {
    return null;
  }
}

/** What the loadout image draws: the tray keeps its items across a class switch, and a
 * picture headed with the class leaves out the ones it can't wear (as the server does). */
export function imageItems(cls: string, items: Cosmetic[]): Cosmetic[] {
  return items.filter((i) => i.used_by_classes.includes(cls));
}

/** The server-drawn picture of this loadout (the same one a shared link previews with). */
export function imagePath(cls: string, items: Cosmetic[]): string {
  return `/og/b/${encodeLoadout(cls, items)}.png`;
}

export function imageFilename(cls: string): string {
  return `${classSlug(cls)}-loadout.png`;
}

export function shareUrl(cls: string, items: Cosmetic[]): string {
  return `${location.origin}${buildPath(encodeLoadout(cls, items))}`;
}
