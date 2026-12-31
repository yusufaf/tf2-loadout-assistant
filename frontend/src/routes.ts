/**
 * The app's URLs, as pure functions: no router dependency, and testable without a DOM.
 *
 *   /                    the default bench
 *   /<class>?q=<search>  a class's bench, with its search
 *   /item/<defindex>-<name-slug>
 *   /regions             every equip region
 *   /region/<slug>       one equip region
 *   /b/<payload>         a shared loadout (the payload grammar belongs to shareLink.ts)
 *
 * `src/tf2_loadout/spa.py` serves index.html for exactly these paths, so the two mirror
 * each other the way conflicts.ts mirrors conflicts.py.
 *
 * Item, region, build and home URLs are landings: the URL keeps showing one only while the
 * bench still holds what it set up, then gives way to the plain bench URL. An item or
 * region landing is also what puts its page in the grid's place (`isPageLanding`).
 */
import type { Cosmetic } from "./api";
import { CLASSES } from "./classes";
import { decodeLoadout } from "./shareLink";

export const DEFAULT_CLASS = "Spy";

// The tray's initial value. Every edit makes a new array, so identity with this means
// untouched, even when an edit has emptied the tray again.
export const NO_LOADOUT: Cosmetic[] = [];

// Digits spelled [0-9], as in spa.py, where Python's \d would also match non-ASCII ones.
const ITEM_PATH = /^\/item\/([1-9][0-9]{0,9})(?:-[^/]*)?$/;
export const REGIONS_PATH = "/regions";
const REGION_PATH = /^\/region\/([a-z0-9]+(?:-[a-z0-9]+)*)$/;
const BUILD_PATH = /^\/b\/(.+)$/;

export type Route =
  | { kind: "home"; q: string }
  | { kind: "class"; cls: string; q: string }
  | { kind: "item"; defindex: number; path: string }
  | { kind: "regions" }
  | { kind: "region"; slug: string }
  | { kind: "build"; payload: string }
  | { kind: "unknown" };

export type Landing =
  | { kind: "home" }
  /** `name` is null until the item's lookup resolves. */
  | { kind: "item"; defindex: number; path: string; cls: string; name: string | null }
  /** `inApp`: opened from a link here rather than by URL or Back, so it takes focus. */
  | { kind: "regions"; path: string; cls: string; inApp: boolean }
  | { kind: "region"; slug: string; path: string; cls: string; inApp: boolean }
  | { kind: "build"; path: string; cls: string; loadout: readonly Cosmetic[] };

/** A landing whose page takes the grid's place. */
export type PageLanding = Extract<Landing, { kind: "item" | "regions" | "region" }>;

export function isPageLanding(landing: Landing | null): landing is PageLanding {
  return landing?.kind === "item" || landing?.kind === "regions" || landing?.kind === "region";
}

export const HOME: Landing = { kind: "home" };

export interface UrlBench {
  cls: string;
  query: string;
  loadout: readonly Cosmetic[];
}

export interface InitialView {
  cls: string;
  query: string;
  landing: Landing | null;
  badBuild: boolean;
}

export function classSlug(cls: string): string {
  return cls.toLowerCase();
}

const CLASS_BY_SLUG = new Map(CLASSES.map((c) => [classSlug(c), c]));

export function parseRoute(loc: { pathname: string; search: string }): Route {
  const params = new URLSearchParams(loc.search);
  // A share link from before /b/ existed.
  const legacy = params.get("build");
  if (legacy !== null) return { kind: "build", payload: legacy };
  const q = params.get("q") ?? "";
  const path = loc.pathname;
  if (path === "/") return { kind: "home", q };
  const cls = CLASS_BY_SLUG.get(path.slice(1));
  if (cls) return { kind: "class", cls, q };
  const item = ITEM_PATH.exec(path);
  if (item) return { kind: "item", defindex: Number(item[1]), path };
  if (path === REGIONS_PATH) return { kind: "regions" };
  const region = REGION_PATH.exec(path);
  if (region) return { kind: "region", slug: region[1] };
  const build = BUILD_PATH.exec(path);
  if (build) return { kind: "build", payload: build[1] };
  return { kind: "unknown" };
}

/** "The Macho Mann" -> "30085-the-macho-mann". Keyed on the defindex: names change, and
 * Valve reuses them across defindexes, so the name part is only for people. */
export function itemSlug(defindex: number, name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug ? `${defindex}-${slug}` : String(defindex);
}

export function benchPath(cls: string, q: string): string {
  const path = `/${classSlug(cls)}`;
  return q ? `${path}?${new URLSearchParams({ q })}` : path;
}

export function itemPath(item: Pick<Cosmetic, "defindex" | "name">): string {
  return `/item/${itemSlug(item.defindex, item.name)}`;
}

/** Mirrors region_slug in src/tf2_loadout/regions.py: "whole_head" -> "whole-head". */
export function regionSlug(name: string): string {
  return name.toLowerCase().replaceAll("_", "-");
}

export function regionLabel(slug: string): string {
  return slug.replaceAll("-", " ");
}

export function regionPath(slug: string): string {
  return `/region/${slug}`;
}

export function buildPath(payload: string): string {
  return `/b/${payload}`;
}

/** The class an item page opens on: the current one if it can wear the item. */
export function itemClass(item: Pick<Cosmetic, "used_by_classes">, current: string): string {
  if (item.used_by_classes.includes(current)) return current;
  return CLASSES.find((c) => item.used_by_classes.includes(c)) ?? current;
}

export function landingHolds(landing: Landing, bench: UrlBench): boolean {
  switch (landing.kind) {
    case "home":
      return bench.cls === DEFAULT_CLASS && bench.query === "";
    case "item":
    case "regions":
    case "region":
      return bench.cls === landing.cls && bench.query === "";
    case "build":
      // Identity, as canUndoAdvisor: any edit makes a new array, even one that leaves
      // the same items.
      return bench.cls === landing.cls && bench.loadout === landing.loadout;
  }
}

/** The same landing while it holds (so a state setter can bail out), else null. */
export function settleLanding(landing: Landing | null, bench: UrlBench): Landing | null {
  return landing && landingHolds(landing, bench) ? landing : null;
}

export function urlPath(landing: Landing | null, bench: UrlBench): string {
  if (!landing) return benchPath(bench.cls, bench.query);
  return landing.kind === "home" ? "/" : landing.path;
}

/** What the history entry being left should say, so Back is safe. Back to an item or region
 * page re-runs only its lookup; Back to a build would load it over the tray, so a build becomes a
 * plain bench. */
export function leavingPath(held: Landing | null, cls: string, query: string): string {
  switch (held?.kind) {
    case "home":
      return "/";
    case "item":
    case "regions":
    case "region":
      return held.path;
    default:
      return benchPath(cls, query);
  }
}

/** `target`'s path and q, keeping the current URL's other params (?auth= waiting for its
 * own reader) and hash. */
export function withPath(
  current: { pathname: string; search: string; hash: string },
  target: string
): string {
  const url = new URL(target, "https://x.invalid");
  const params = new URLSearchParams(current.search);
  params.delete("q");
  const q = url.searchParams.get("q");
  if (q !== null) params.set("q", q);
  const qs = params.toString();
  return url.pathname + (qs ? `?${qs}` : "") + current.hash;
}

export const SITE_TITLE = "TF2 Loadout Assistant";

/** Pinned against class_title in src/tf2_loadout/pages.py. */
export function classTitle(cls: string): string {
  return `${cls} cosmetics — ${SITE_TITLE}`;
}

/** Pinned against item_title in src/tf2_loadout/pages.py. */
export function itemTitle(name: string): string {
  return `${name}: equip region and conflicts — ${SITE_TITLE}`;
}

/** Pinned against REGIONS_TITLE in src/tf2_loadout/pages.py. */
export const REGIONS_TITLE = `TF2 equip regions and which cosmetics conflict — ${SITE_TITLE}`;

/** Pinned against region_title in src/tf2_loadout/pages.py. */
export function regionTitle(label: string): string {
  return `TF2 ${label} equip region: cosmetics and conflicts — ${SITE_TITLE}`;
}

/** The tab title for the bench. `opened` is the path the page loaded at and the title the
 * server gave it.
 *
 * Chosen by landing kind, never by identity: `loadItem` and `loadShared` replace the
 * landing object once their lookup resolves, and Back to `/` sets `HOME` again. Only the
 * opened URL (or Back/Forward to it, or a Retry of its lookup) can be a build landing,
 * since `leavingPath` rewrites a build's entry, so `opened` always describes those. An
 * item can also be opened from the bench, so its path has to match. */
export function documentTitle(
  held: Landing | null,
  cls: string,
  opened: { path: string; title: string }
): string {
  if (held === null) return classTitle(cls);
  switch (held.kind) {
    case "home":
      return SITE_TITLE;
    case "item":
      if (held.name !== null) return itemTitle(held.name);
      return held.path === opened.path ? opened.title : SITE_TITLE;
    case "regions":
      return REGIONS_TITLE;
    case "region":
      return regionTitle(regionLabel(held.slug));
    case "build":
      return opened.title;
  }
}

/** `current` is the class in use, which an item or region page keeps until its lookup says
 * it can't. */
export function initialView(route: Route, current: string = DEFAULT_CLASS): InitialView {
  const home: InitialView = { cls: DEFAULT_CLASS, query: "", landing: HOME, badBuild: false };
  switch (route.kind) {
    case "home":
      return { ...home, query: route.q, landing: route.q ? null : HOME };
    case "class":
      return { cls: route.cls, query: route.q, landing: null, badBuild: false };
    case "item":
      return {
        ...home,
        cls: current,
        landing: {
          kind: "item",
          defindex: route.defindex,
          path: route.path,
          cls: current,
          name: null,
        },
      };
    case "regions":
      return {
        ...home,
        cls: current,
        landing: { kind: "regions", path: REGIONS_PATH, cls: current, inApp: false },
      };
    case "region":
      return {
        ...home,
        cls: current,
        landing: {
          kind: "region",
          slug: route.slug,
          path: regionPath(route.slug),
          cls: current,
          inApp: false,
        },
      };
    case "build": {
      const decoded = decodeLoadout(route.payload);
      if (!decoded) return { ...home, badBuild: true };
      return {
        cls: decoded.cls,
        query: "",
        landing: {
          kind: "build",
          path: buildPath(route.payload),
          cls: decoded.cls,
          loadout: NO_LOADOUT,
        },
        badBuild: false,
      };
    }
    case "unknown":
      return home;
  }
}
