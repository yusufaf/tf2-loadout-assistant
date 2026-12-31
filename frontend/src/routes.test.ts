import { describe, expect, it } from "vitest";
import type { Cosmetic } from "./api";
import { CLASSES } from "./classes";
import {
  DEFAULT_CLASS,
  HOME,
  NO_LOADOUT,
  REGIONS_TITLE,
  benchPath,
  buildPath,
  classSlug,
  classTitle,
  documentTitle,
  initialView,
  isPageLanding,
  itemClass,
  itemPath,
  itemSlug,
  itemTitle,
  landingHolds,
  leavingPath,
  parseRoute,
  regionLabel,
  regionPath,
  regionSlug,
  regionTitle,
  settleLanding,
  urlPath,
  withPath,
  type Landing,
} from "./routes";
import { decodeLoadout, encodeLoadout } from "./shareLink";

const at = (pathname: string, search = "") => parseRoute({ pathname, search });
const items = (ids: number[]) => ids.map((defindex) => ({ defindex }) as Cosmetic);
const SPY_BUILD = encodeLoadout("Spy", items([1, 2]));
// The same build as links shared before the path grammar spelled it.
const LEGACY_SPY_BUILD = "eyJjIjoiU3B5IiwiZCI6WzEsMl19";

describe("parseRoute", () => {
  it.each([
    ["/", "", { kind: "home", q: "" }],
    ["/", "?q=hat", { kind: "home", q: "hat" }],
    ["/spy", "", { kind: "class", cls: "Spy", q: "" }],
    ["/spy", "?q=fedora+hat", { kind: "class", cls: "Spy", q: "fedora hat" }],
    ["/Spy", "", { kind: "unknown" }],
    ["/spy/", "", { kind: "unknown" }],
    ["/item/30085-the-macho-mann", "", { kind: "item", defindex: 30085, path: "/item/30085-the-macho-mann" }],
    ["/item/30085", "", { kind: "item", defindex: 30085, path: "/item/30085" }],
    ["/item/0", "", { kind: "unknown" }],
    ["/item/01", "", { kind: "unknown" }],
    ["/item/abc", "", { kind: "unknown" }],
    ["/item/1/x", "", { kind: "unknown" }],
    ["/item/1\u0662", "", { kind: "unknown" }],
    ["/regions", "", { kind: "regions" }],
    ["/regions/", "", { kind: "unknown" }],
    ["/region/hat", "", { kind: "region", slug: "hat" }],
    ["/region/whole-head", "", { kind: "region", slug: "whole-head" }],
    ["/region/Hat", "", { kind: "unknown" }],
    ["/region/whole_head", "", { kind: "unknown" }],
    ["/region/-hat", "", { kind: "unknown" }],
    ["/region/", "", { kind: "unknown" }],
    ["/region/hat/x", "", { kind: "unknown" }],
    ["/b/eyJabc", "", { kind: "build", payload: "eyJabc" }],
    ["/b/1/spy/x", "", { kind: "build", payload: "1/spy/x" }],
    ["/b/", "", { kind: "unknown" }],
    ["/foo", "", { kind: "unknown" }],
    ["/", "?build=X", { kind: "build", payload: "X" }],
    ["/scout", "?build=X&q=hat", { kind: "build", payload: "X" }],
  ])("%s%s", (pathname, search, route) => {
    expect(at(pathname, search)).toEqual(route);
  });

  it("reads a share link's path back to the same build", () => {
    const route = at(buildPath(SPY_BUILD));
    expect(route.kind).toBe("build");
    if (route.kind !== "build") return;
    expect(decodeLoadout(route.payload)).toEqual({ cls: "Spy", defindexes: [1, 2] });
  });
});

describe("classSlug and benchPath", () => {
  it("round-trips every class through its bench path", () => {
    for (const c of CLASSES) {
      expect(classSlug(c)).toBe(c.toLowerCase());
      expect(at(benchPath(c, ""))).toEqual({ kind: "class", cls: c, q: "" });
    }
  });

  it("puts the search in ?q=", () => {
    expect(benchPath("Spy", "")).toBe("/spy");
    expect(benchPath("Spy", "fedora hat")).toBe("/spy?q=fedora+hat");
    const url = new URL(benchPath("Heavy", "a&b=c#d"), "https://x.test");
    expect(at(url.pathname, url.search)).toEqual({ kind: "class", cls: "Heavy", q: "a&b=c#d" });
  });
});

describe("itemSlug", () => {
  it.each([
    [30085, "The Macho Mann", "30085-the-macho-mann"],
    [1, "Gentleman's Gatsby", "1-gentlemans-gatsby"],
    [2, "Pyro’s Beanie", "2-pyros-beanie"],
    [3, "Le Héros", "3-le-heros"],
    [4, "!!!", "4"],
    [5, "  -- Hat (2024) --  ", "5-hat-2024"],
  ])("%i %s", (defindex, name, slug) => {
    expect(itemSlug(defindex, name)).toBe(slug);
  });

  it("builds an item path the parser reads back", () => {
    const path = itemPath({ defindex: 30085, name: "The Macho Mann" });
    expect(path).toBe("/item/30085-the-macho-mann");
    expect(at(path)).toEqual({ kind: "item", defindex: 30085, path });
  });
});

describe("region paths", () => {
  it("spells a region's URL so the parser reads it back", () => {
    expect(regionSlug("whole_head")).toBe("whole-head");
    expect(regionLabel("whole-head")).toBe("whole head");
    expect(regionPath("whole-head")).toBe("/region/whole-head");
    expect(at(regionPath("whole-head"))).toEqual({ kind: "region", slug: "whole-head" });
  });
});

describe("itemClass", () => {
  it("keeps the current class when it can wear the item", () => {
    expect(itemClass({ used_by_classes: ["Spy", "Scout"] }, "Spy")).toBe("Spy");
  });

  it("otherwise picks the first class in picker order", () => {
    expect(itemClass({ used_by_classes: ["Spy", "Soldier"] }, "Heavy")).toBe("Soldier");
  });

  it("keeps the current class when the item lists none", () => {
    expect(itemClass({ used_by_classes: [] }, "Heavy")).toBe("Heavy");
  });
});

const REGIONS: Landing = { kind: "regions", path: "/regions", cls: "Spy", inApp: true };
const REGION: Landing = {
  kind: "region",
  slug: "hat",
  path: "/region/hat",
  cls: "Spy",
  inApp: true,
};

describe("isPageLanding", () => {
  it("is true for what replaces the grid", () => {
    const item: Landing = { kind: "item", defindex: 1, path: "/item/1", cls: "Spy", name: null };
    const build: Landing = { kind: "build", path: "/b/x", cls: "Spy", loadout: [] };
    expect([item, REGION, REGIONS].every(isPageLanding)).toBe(true);
    expect([HOME, build, null].some(isPageLanding)).toBe(false);
  });
});

describe("landingHolds and settleLanding", () => {
  const tray = items([1]);
  const bench = (cls: string, query = "", loadout: readonly Cosmetic[] = NO_LOADOUT) => ({
    cls,
    query,
    loadout,
  });

  it("holds home only on the untouched default bench", () => {
    expect(landingHolds(HOME, bench(DEFAULT_CLASS))).toBe(true);
    expect(landingHolds(HOME, bench(DEFAULT_CLASS, "hat"))).toBe(false);
    expect(landingHolds(HOME, bench("Scout"))).toBe(false);
  });

  it("holds an item page through tray edits, until a search or a class change", () => {
    const item: Landing = { kind: "item", defindex: 1, path: "/item/1-x", cls: "Spy", name: "X" };
    expect(landingHolds(item, bench("Spy"))).toBe(true);
    expect(landingHolds(item, bench("Spy", "", tray))).toBe(true);
    expect(landingHolds(item, bench("Spy", "f"))).toBe(false);
    expect(landingHolds(item, bench("Scout"))).toBe(false);
  });

  it("holds the region pages as it does an item's", () => {
    for (const page of [REGION, REGIONS]) {
      expect(landingHolds(page, bench("Spy", "", tray))).toBe(true);
      expect(landingHolds(page, bench("Spy", "f"))).toBe(false);
      expect(landingHolds(page, bench("Scout"))).toBe(false);
    }
  });

  it("holds a build only while the tray is the same array", () => {
    const build: Landing = { kind: "build", path: "/b/x", cls: "Spy", loadout: tray };
    expect(landingHolds(build, bench("Spy", "hat", tray))).toBe(true);
    expect(landingHolds(build, bench("Spy", "", [...tray]))).toBe(false);
    expect(landingHolds(build, bench("Scout", "", tray))).toBe(false);
  });

  it("returns the same landing while it holds, and null once it doesn't", () => {
    expect(settleLanding(HOME, bench(DEFAULT_CLASS))).toBe(HOME);
    expect(settleLanding(HOME, bench("Scout"))).toBeNull();
    expect(settleLanding(null, bench(DEFAULT_CLASS))).toBeNull();
  });
});

describe("urlPath", () => {
  it("shows a held landing's path, else the bench", () => {
    const b = { cls: "Spy", query: "hat", loadout: NO_LOADOUT };
    expect(urlPath(HOME, b)).toBe("/");
    expect(
      urlPath({ kind: "item", defindex: 1, path: "/item/1-x", cls: "Spy", name: null }, b)
    ).toBe("/item/1-x");
    expect(urlPath(null, b)).toBe("/spy?q=hat");
  });
});

describe("leavingPath", () => {
  it("keeps home and item entries as they are", () => {
    expect(leavingPath(HOME, "Spy", "")).toBe("/");
    expect(
      leavingPath(
        { kind: "item", defindex: 1, path: "/item/1-x", cls: "Scout", name: "X" },
        "Scout",
        ""
      )
    ).toBe("/item/1-x");
  });

  it("keeps region pages as they are", () => {
    expect(leavingPath(REGION, "Spy", "")).toBe("/region/hat");
    expect(leavingPath(REGIONS, "Spy", "")).toBe("/regions");
  });

  it("turns a build into a plain bench, so Back never loads it over the tray", () => {
    expect(
      leavingPath({ kind: "build", path: "/b/1/spy/1", cls: "Spy", loadout: [] }, "Spy", "hat")
    ).toBe("/spy?q=hat");
  });

  it("settles a plain bench to its class and search", () => {
    expect(leavingPath(null, "Pyro", "mask")).toBe("/pyro?q=mask");
  });
});

describe("withPath", () => {
  const here = (pathname: string, search = "", hash = "") => ({ pathname, search, hash });

  it("swaps the path and search, keeping other params and the hash", () => {
    expect(withPath(here("/spy", "?q=old&auth=failed", "#x"), "/scout?q=new")).toBe(
      "/scout?auth=failed&q=new#x"
    );
  });

  it("drops q when the target has none", () => {
    expect(withPath(here("/spy", "?q=old"), "/spy")).toBe("/spy");
    expect(withPath(here("/spy", "?auth=failed&q=old"), "/")).toBe("/?auth=failed");
  });
});

describe("initialView", () => {
  it("lands home on the default bench", () => {
    expect(initialView(at("/"))).toEqual({
      cls: DEFAULT_CLASS,
      query: "",
      landing: HOME,
      badBuild: false,
    });
  });

  it("keeps a home search as a plain bench", () => {
    expect(initialView(at("/", "?q=hat"))).toMatchObject({ query: "hat", landing: null });
  });

  it("opens a class path on that class", () => {
    expect(initialView(at("/scout", "?q=cap"))).toEqual({
      cls: "Scout",
      query: "cap",
      landing: null,
      badBuild: false,
    });
  });

  it("holds an item path on the untouched bench while the item loads", () => {
    expect(initialView(at("/item/30085-anything"))).toEqual({
      cls: DEFAULT_CLASS,
      query: "",
      landing: {
        kind: "item",
        defindex: 30085,
        path: "/item/30085-anything",
        cls: DEFAULT_CLASS,
        name: null,
      },
      badBuild: false,
    });
  });

  it("opens an item on the class already in use, and nothing else", () => {
    expect(initialView(at("/item/30085"), "Heavy")).toMatchObject({
      cls: "Heavy",
      landing: { kind: "item", cls: "Heavy" },
    });
    expect(initialView(at("/"), "Heavy").cls).toBe(DEFAULT_CLASS);
    expect(initialView(at("/scout"), "Heavy").cls).toBe("Scout");
  });

  it("opens region pages on the class already in use", () => {
    expect(initialView(at("/region/hat"), "Heavy")).toEqual({
      cls: "Heavy",
      query: "",
      landing: { kind: "region", slug: "hat", path: "/region/hat", cls: "Heavy", inApp: false },
      badBuild: false,
    });
    expect(initialView(at("/regions"), "Heavy")).toEqual({
      cls: "Heavy",
      query: "",
      landing: { kind: "regions", path: "/regions", cls: "Heavy", inApp: false },
      badBuild: false,
    });
  });

  it("opens a build on its class and holds it on the empty tray", () => {
    const payload = encodeLoadout("Heavy", items([3]));
    expect(initialView(at(buildPath(payload)))).toEqual({
      cls: "Heavy",
      query: "",
      landing: { kind: "build", path: buildPath(payload), cls: "Heavy", loadout: NO_LOADOUT },
      badBuild: false,
    });
  });

  it("moves a legacy ?build= link to its /b/ path", () => {
    const view = initialView(at("/", `?build=${LEGACY_SPY_BUILD}`));
    expect(view.cls).toBe("Spy");
    expect(view.landing).toMatchObject({ kind: "build", path: `/b/${LEGACY_SPY_BUILD}` });
  });

  it("opens a base64 /b/ link on its own path", () => {
    const path = `/b/${LEGACY_SPY_BUILD}`;
    expect(initialView(at(path))).toMatchObject({
      cls: "Spy",
      landing: { kind: "build", path },
      badBuild: false,
    });
  });

  it("keeps a link's paint and effect slots in its path", () => {
    const path = "/b/1/spy/5.p5027";
    expect(initialView(at(path)).landing).toMatchObject({ kind: "build", path });
  });

  it("flags a broken build and lands home", () => {
    expect(initialView(at("/b/garbage!!"))).toEqual({
      cls: DEFAULT_CLASS,
      query: "",
      landing: HOME,
      badBuild: true,
    });
  });

  it("sends an unknown path home", () => {
    expect(initialView(at("/nope"))).toEqual({
      cls: DEFAULT_CLASS,
      query: "",
      landing: HOME,
      badBuild: false,
    });
  });
});

describe("documentTitle", () => {
  const opened = { path: "/item/1", title: "Opened — TF2 Loadout Assistant" };
  const item = (name: string | null, path = "/item/1"): Landing => ({
    kind: "item",
    defindex: 1,
    path,
    cls: "Spy",
    name,
  });
  const build = (): Landing => ({ kind: "build", path: "/b/1/spy/1", cls: "Spy", loadout: [] });

  // Pinned against class_title / item_title in src/tf2_loadout/pages.py.
  it("spells the class and item titles the server renders", () => {
    expect(classTitle("Spy")).toBe("Spy cosmetics — TF2 Loadout Assistant");
    expect(itemTitle("Spy Fedora")).toBe("Spy Fedora: equip region and conflicts — TF2 Loadout Assistant");
  });

  // Pinned against region_title / REGIONS_TITLE in src/tf2_loadout/pages.py.
  it("spells the region titles the server renders", () => {
    expect(regionTitle("whole head")).toBe(
      "TF2 whole head equip region: cosmetics and conflicts — TF2 Loadout Assistant"
    );
    expect(REGIONS_TITLE).toBe(
      "TF2 equip regions and which cosmetics conflict — TF2 Loadout Assistant"
    );
    expect(documentTitle(REGION, "Spy", opened)).toBe(regionTitle("hat"));
    expect(documentTitle(REGIONS, "Spy", opened)).toBe(REGIONS_TITLE);
  });

  it("names the class on a plain bench", () => {
    expect(documentTitle(null, "Spy", opened)).toBe("Spy cosmetics — TF2 Loadout Assistant");
  });

  it("uses the site title at home, never the opened one", () => {
    expect(documentTitle(HOME, "Spy", opened)).toBe("TF2 Loadout Assistant");
    expect(documentTitle({ kind: "home" }, "Spy", opened)).toBe("TF2 Loadout Assistant");
  });

  it("keeps the opened title while an item lookup hasn't named it", () => {
    expect(documentTitle(item(null), "Spy", opened)).toBe(opened.title);
  });

  it("doesn't lend the opened title to another item still loading", () => {
    expect(documentTitle(item(null, "/item/2"), "Spy", opened)).toBe("TF2 Loadout Assistant");
  });

  it("names a resolved item, whichever landing object carries it", () => {
    expect(documentTitle(item("Spy Fedora"), "Spy", opened)).toBe(
      "Spy Fedora: equip region and conflicts — TF2 Loadout Assistant",
    );
    expect(documentTitle(item("Spy Fedora"), "Spy", opened)).toBe(
      "Spy Fedora: equip region and conflicts — TF2 Loadout Assistant",
    );
  });

  it("gives a build the opened title, also after a Retry re-sets the landing", () => {
    expect(documentTitle(build(), "Spy", opened)).toBe(opened.title);
    expect(documentTitle(build(), "Pyro", opened)).toBe(opened.title);
  });
});
