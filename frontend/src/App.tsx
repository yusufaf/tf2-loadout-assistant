import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  fetchCosmeticDetail,
  fetchCosmetics,
  fetchConflicts,
  fetchConflictMatrix,
  fetchEquipRegions,
  fetchChatAvailable,
  fetchMe,
  steamLoginUrl,
  fetchInventory,
  fetchLoadoutImage,
  lookupCosmetics,
  formatPrice,
  formatLoadoutTotal,
  backpackUrl,
  type Cosmetic,
  type Conflict,
  type EquipRegions,
} from "./api";
import {
  backpackBusy,
  backpackFailed,
  backpackRefreshFailed,
  ownedDefindexes,
  ownedDisabledReason,
  ownedEnabled,
  reloadRequest,
  settleBackpack,
  type BackpackState,
} from "./backpack";
import {
  DEFAULT_FILTERS,
  applyFilters,
  benchForSuggestion,
  canUndoAdvisor,
  clashingIds,
  rebaseAdvisorUndo,
  toggleEquip,
  type AdvisorUndo,
  type FilterState,
} from "./filters";
import { MAX_EQUIPPED, type ConflictMatrix } from "./conflicts";
import { CLASSES } from "./classes";
import AppLink from "./AppLink";
import FilterBar from "./FilterBar";
import ItemPage from "./ItemPage";
import { RegionIndex, RegionPage } from "./RegionPage";
import { regionClass } from "./regions";
import { isPlainClick, loadFor, type ItemLoad } from "./itemDetail";
import { useSavedLoadouts } from "./useSavedLoadouts";
import { mergeFresh } from "./savedLoadouts";
import {
  decodeLoadout,
  imageFilename,
  imageItems,
  imagePath,
  shareUrl,
  type SharedBuild,
} from "./shareLink";
import { withoutParam } from "./urlParams";
import {
  NO_LOADOUT,
  REGIONS_PATH,
  benchPath,
  buildPath,
  documentTitle,
  initialView,
  isPageLanding,
  itemClass,
  itemPath,
  leavingPath,
  parseRoute,
  regionPath,
  settleLanding,
  urlPath,
  withPath,
  type Landing,
  type Route,
} from "./routes";
import ChatPanel from "./ChatPanel";
import {
  catchUpWithSignOut,
  listenForMissedSignOut,
  listenForSignOut,
  signOutAndForget,
} from "./signOut";
import {
  recheckRequest,
  settleSignIn,
  signedInAs,
  signedInMe,
  signInFailed,
  signInRechecking,
  signInSettled,
  type SignInState,
} from "./signInCheck";

// History writes from typing wait this long, as the grid's fetch does: each URL is an
// analytics pageview and browsers rate-cap history calls.
const URL_SYNC_MS = 200;

// WebKit and Firefox throw SecurityError past their history rate cap; uncaught in an
// effect, that would reach ErrorBoundary and blank the bench. The next write catches up.
function writeUrl(method: "pushState" | "replaceState", target: string): void {
  try {
    history[method](method === "pushState" ? null : history.state, "", target);
  } catch {
    // rate-capped: dropped on purpose
  }
}

// The browser reads an export's blob URL after click() returns, so revoking it in the
// same tick can cancel the download. 40 s is FileSaver.js's value for the same race.
const EXPORT_URL_LIFETIME_MS = 40_000;
const IMAGE_FAILED_NOTE = "Couldn't make the image. Try again in a moment.";
const IMAGE_PARTIAL_NOTE = "Some icons didn't load. Try again for the full image.";
const IMAGE_LEFT_OUT_NOTE = "The image leaves out items this class can't wear.";
const IMAGE_NONE_FIT_NOTE = "None of these items fit this class, so there's nothing to draw.";

const BENCH_UNREACHABLE = "Can't reach the bench. Is the API running?";

// What the grid filters with until the matrix loads: same-region clashes only.
const NO_MATRIX: ConflictMatrix = {};

export default function App() {
  // The URL the page was opened at, read once. Later URL changes come from this tab
  // (the sync effect, `changeClass`) or from Back/Forward (`arrive`).
  const [route] = useState<Route>(() => parseRoute(location));
  const [view] = useState(() => initialView(route));
  // The server renders the opened URL's own title; read once, before any effect sets it.
  const [opened] = useState(() => ({ path: location.pathname, title: document.title }));
  const [cls, setCls] = useState(view.cls);
  const [query, setQuery] = useState(view.query);
  // The item, shared build or home page the URL still shows; null once the bench has
  // moved on and the URL is the plain `/<class>?q=` (rules in routes.ts).
  const [landing, setLanding] = useState<Landing | null>(view.landing);
  const [cosmetics, setCosmetics] = useState<Cosmetic[]>([]);
  // The class and search `cosmetics` answers. `status` can't say: it goes back to loading
  // in an effect, one render after a class change or a cleared search.
  const [listed, setListed] = useState<{ cls: string; query: string } | null>(null);
  const [itemLoad, setItemLoad] = useState<ItemLoad | null>(null);
  const itemToken = useRef(0);
  const [status, setStatus] = useState("Loading the backpack…");
  const [loadout, setLoadout] = useState<Cosmetic[]>(NO_LOADOUT);
  // Layout, not passive: the ref updates in the same commit as an edit, so a lookup that
  // resolves just after a click already sees it.
  const loadoutRef = useRef(loadout);
  useLayoutEffect(() => {
    loadoutRef.current = loadout;
  }, [loadout]);
  // Same, for the shared-link loader: a class switch doesn't touch the tray, so it needs
  // its own check.
  const clsRef = useRef(cls);
  useLayoutEffect(() => {
    clsRef.current = cls;
  }, [cls]);
  const urlTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [sharedLoading, setSharedLoading] = useState(false);
  // The link a failed lookup was for, kept so its note can Retry: the URL may have moved
  // on since.
  const [sharedFailed, setSharedFailed] = useState<{
    build: SharedBuild;
    path: string | null;
  } | null>(null);
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS);
  const [matrix, setMatrix] = useState<ConflictMatrix | null>(null);
  const [matrixFailed, setMatrixFailed] = useState(false);
  const [regions, setRegions] = useState<EquipRegions | null>(null);
  const [regionsFailed, setRegionsFailed] = useState(false);
  const [shareNote, setShareNote] = useState("");
  const [imageBusy, setImageBusy] = useState(false);
  // The bench before the last advisor Equip. Offered only while `applied` is still the
  // bench: any later edit makes a new array, or a new class, and retires the Undo. A
  // class switch must also clear it (see `changeClass`), or switching back revives it.
  // Sign-out clears it too (`showSignedOut`, and a missed sign-out), so the next player
  // isn't offered the previous one's bench.
  const [advisorUndo, setAdvisorUndo] = useState<AdvisorUndo | null>(null);
  const [pinnedNotes, setPinnedNotes] = useState<string[]>([]);
  const [chatAvailable, setChatAvailable] = useState(false);
  // The sign-in probe's answer. The advisor waits for the first one to settle
  // (`AUTH_ME_TIMEOUT_MS` bounds it), because a saved conversation is only shown to the
  // account it was made under.
  const [signIn, setSignIn] = useState<SignInState>({ kind: "checking" });
  // Bumped on sign-out to remount ChatPanel empty. Not keyed on the SteamID: a sign-in
  // Retry that turns a failed probe into signed-in would remount it mid-turn. An empty
  // panel switches to the new viewer by itself.
  const [chatEpoch, setChatEpoch] = useState(0);
  // A logout request is in flight: Sign out is disabled and the advisor unmounted, so
  // nothing in this tab can save a key or turn between the clear and the answer.
  const [signingOut, setSigningOut] = useState(false);
  const [authNote, setAuthNote] = useState("");
  // Bumped by the bench Retry to re-run the grid fetch and the mount probes (chat, sign-in,
  // conflict matrix). The backpack has its own Retry.
  const [apiRetry, setApiRetry] = useState(0);
  // Bumped on sign-out so a sign-in probe that was already in flight can't land after it.
  const meToken = useRef(0);
  const [backpack, setBackpack] = useState<BackpackState>({ kind: "signed_out" });
  const backpackToken = useRef(0);
  const me = signedInMe(signIn);
  const steamId = signedInAs(signIn);
  const saved = useSavedLoadouts(steamId);
  const savedLocked = saved.busy || saved.status !== "ready";
  const classbarRef = useRef<HTMLDivElement>(null);
  const regionsHeadingRef = useRef<HTMLHeadingElement>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const loadToken = useRef(0);

  // Hide the advisor entirely when the API has no LLM configured. Probed at mount and
  // again on the bench Retry; it only ever turns the advisor on, so a Retry while the
  // API is still down can't unmount the panel and its transcript.
  useEffect(() => {
    fetchChatAvailable().then((ok) => setChatAvailable((prev) => prev || ok));
  }, [apiRetry]);

  // Probe sign-in state. A probe in flight at sign-out is dropped by the token.
  function probeSignIn() {
    const token = meToken.current;
    fetchMe().then((m) => {
      if (token === meToken.current) setSignIn((prev) => settleSignIn(prev, m));
    });
  }

  // At mount and on the bench Retry; an unconfigured auth service reads as signed out.
  // The settle rules are in `signInCheck.ts`.
  useEffect(() => probeSignIn(), [apiRetry]);

  // The sign-in note's Retry: re-runs only the probe.
  function recheckSignIn() {
    const next = recheckRequest(signIn);
    if (!next) return;
    setSignIn(next);
    probeSignIn();
  }

  // The session cookie is gone, from this tab's Sign out or another's. `meToken` too: a
  // probe still in flight is dropped. The advisor's Undo goes too.
  function showSignedOut() {
    meToken.current++;
    setSignIn({ kind: "signed_out" });
    setAuthNote("");
    setAdvisorUndo(null);
  }

  // Another tab started or finished signing out; `listenForSignOut` has already
  // forgotten this tab's key and chat. Remount the advisor so its state goes too, say
  // why it emptied (that tab's request may still fail, leaving this one signed in), and
  // once the shared cookie is cleared, show it.
  //
  // Then catch up on a sign-out this tab missed while closed (a reopened tab gets its
  // tab-only key back). Checked after subscribing, so no sign-out falls between the
  // two, and silently: the advisor can't be mounted yet (`signIn` starts `checking`,
  // `chatAvailable` false), and a brand-new tab also reads as missed with nothing to
  // clear. StrictMode's second run finds nothing left to do.
  useEffect(() => {
    const stop = listenForSignOut((news) => {
      setChatEpoch((n) => n + 1);
      if (news === "signed_out") return showSignedOut();
      setAuthNote(
        "Signing out in another tab cleared your advisor key and chat from this tab."
      );
    });
    catchUpWithSignOut();
    return stop;
  }, []);

  // Back from the back/forward cache after a sign-out it slept through: the panel's
  // in-memory key and chat must go, and the advisor's Undo with them, and the page still
  // shows whoever it showed before, so re-check from `checking`. That unmounts the
  // advisor until the probe settles; a failed probe is `unknown`, which grants nothing.
  // The mark is written before the logout request, so that sign-out may have failed: the
  // note doesn't claim it worked.
  useEffect(
    () =>
      listenForMissedSignOut((why) => {
        setChatEpoch((n) => n + 1);
        setAdvisorUndo(null);
        meToken.current++;
        setSignIn({ kind: "checking" });
        setAuthNote(
          why === "signed_out"
            ? "Another tab started signing out while this one was in the background, so its advisor key and chat were cleared."
            : "This tab couldn't confirm nobody signed out while it was in the background, so its advisor key and chat were cleared."
        );
        probeSignIn();
      }),
    []
  );

  // Fetch the backpack once signed in. Not re-run on every render -- the API caches
  // it server-side for ~10min, and `reloadBackpack` is the way to re-read it. The token
  // drops a read that lands after sign-out or a newer reload.
  const signedIn = me !== null;
  useEffect(() => {
    const token = ++backpackToken.current;
    if (!signedIn) {
      setBackpack({ kind: "signed_out" });
      return;
    }
    setBackpack({ kind: "loading" });
    fetchInventory().then((r) => {
      if (token === backpackToken.current) setBackpack(settleBackpack({ kind: "loading" }, r));
    });
  }, [signedIn]);

  // Read ?auth=failed left by a rejected /auth/steam/return redirect, then strip it.
  // Each URL effect strips only its own param, so their order doesn't matter.
  useEffect(() => {
    if (new URLSearchParams(location.search).get("auth") !== "failed") return;
    setAuthNote("Steam sign-in failed. Try again.");
    history.replaceState(null, "", withoutParam(location, "auth"));
  }, []);

  // The conflict matrix is static, so fetch it at mount and on the bench Retry, and
  // filter locally afterwards. The grid falls back to same-region clashes, so there a
  // failure degrades rather than breaks; the item page states the rule as fact, so it
  // shows the failure instead. A failed re-fetch keeps the matrix we have.
  useEffect(() => {
    setMatrixFailed(false);
    fetchConflictMatrix()
      .then(setMatrix)
      .catch(() => setMatrixFailed(true));
  }, [apiRetry]);

  // Open what the URL names, once: a shared build's lookup or an item's. The ref, not
  // an empty deps array alone: StrictMode runs mount effects twice, and a second
  // `loadShared` would trip its own "Kept your changes" check.
  const arrived = useRef(false);
  useEffect(() => {
    if (arrived.current) return;
    arrived.current = true;
    arrive(route, true);
  }, [route]);

  // Back/Forward. A history write still pending for the entry just left must not land
  // on the popped one.
  useEffect(() => {
    const onPop = () => {
      clearTimeout(urlTimer.current);
      arrive(parseRoute(location), false);
    };
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);

  // Keep the URL on the bench. The landing settles during render, on live state (React's
  // "adjust state when other state changes" pattern: no extra committed render); only
  // the history write waits, so typing a search makes one entry, not one per key.
  const held = settleLanding(landing, { cls, query, loadout });
  if (held !== landing) setLanding(held);
  // For the item loader, which yields if the player has left the page meanwhile.
  const landingRef = useRef(held);
  useLayoutEffect(() => {
    landingRef.current = held;
  }, [held]);
  const target = urlPath(held, { cls, query, loadout });
  useEffect(() => {
    urlTimer.current = setTimeout(() => {
      const next = withPath(location, target);
      if (next !== location.pathname + location.search + location.hash) {
        writeUrl("replaceState", next);
      }
    }, URL_SYNC_MS);
    return () => clearTimeout(urlTimer.current);
  }, [target]);

  // The equip regions are static too, but only their own pages need them.
  const needsRegions = held?.kind === "region" || held?.kind === "regions";
  useEffect(() => {
    if (!needsRegions || regions) return;
    let active = true;
    setRegionsFailed(false);
    fetchEquipRegions()
      .then((r) => active && setRegions(r))
      .catch(() => active && setRegionsFailed(true));
    return () => {
      active = false;
    };
  }, [needsRegions, regions, apiRetry]);

  // A region page opens on the class in use; once the region is known, it moves to one
  // that can wear something there. The class and landing change together, or the landing
  // would stop holding. Not while a shared link's lookup is in flight: `loadShared` would
  // take the move for the player's own and drop the loadout.
  useEffect(() => {
    if (held?.kind !== "region" || sharedLoading) return;
    const region = regions?.regions.find((r) => r.slug === held.slug);
    if (!region) return;
    const c = regionClass(region, cls);
    if (c === cls) return;
    setCls(c);
    setLanding({ ...held, cls: c });
    setAdvisorUndo(null);
  }, [held, regions, cls, sharedLoading]);

  // The tab title follows the bench at once; only the URL write waits.
  const title = documentTitle(held, cls, opened);
  useEffect(() => {
    document.title = title;
  }, [title]);

  // Load cosmetics whenever class or (debounced) query changes.
  useEffect(() => {
    let active = true;
    setStatus("Loading the backpack…");
    const t = setTimeout(() => {
      fetchCosmetics(cls, query)
        .then((items) => {
          if (!active) return;
          setCosmetics(items);
          setListed({ cls, query });
          setStatus(items.length ? "" : "No cosmetics match.");
        })
        .catch(() => active && setStatus(BENCH_UNREACHABLE));
    }, 200);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [cls, query, apiRetry]);

  // Re-check conflicts whenever the loadout changes.
  useEffect(() => {
    let active = true;
    fetchConflicts(loadout.map((c) => c.defindex))
      .then((c) => active && setConflicts(c))
      .catch(() => active && setConflicts([]));
    return () => {
      active = false;
    };
  }, [loadout]);

  const clashing = useMemo(() => clashingIds(conflicts), [conflicts]);

  const equippedIds = useMemo(
    () => new Set(loadout.map((c) => c.defindex)),
    [loadout]
  );

  const owned = useMemo(() => new Set(ownedDefindexes(backpack)), [backpack]);
  const canFilterOwned = ownedEnabled(backpack);

  // If the toggle was on and the backpack becomes unavailable (sign-out, a Steam
  // privacy change), turn it back off rather than leave the grid silently empty.
  useEffect(() => {
    if (!canFilterOwned) setFilters((f) => (f.ownedOnly ? { ...f, ownedOnly: false } : f));
  }, [canFilterOwned]);

  function reloadBackpack() {
    const req = reloadRequest(backpack);
    if (!req) return;
    const token = ++backpackToken.current;
    setBackpack(req.next);
    fetchInventory(req.refresh).then((r) => {
      if (token === backpackToken.current) setBackpack(settleBackpack(req.next, r));
    });
  }

  const entries = useMemo(
    () => applyFilters(cosmetics, filters, loadout, matrix ?? NO_MATRIX, owned),
    [cosmetics, filters, loadout, matrix, owned]
  );

  const noteTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(noteTimer.current), []);
  // Passing notes share one slot and clear themselves. Pinned notes (a URL to copy by
  // hand, or a note that fires on page load) each stay until dismissed, so a later
  // passing note never covers one.
  function flashNote(text: string) {
    setShareNote(text);
    // Restart the clock so an earlier note's timer can't blank a newer one early.
    clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setShareNote(""), 2500);
  }
  function pinNote(text: string) {
    setPinnedNotes((ns) => (ns.includes(text) ? ns : [...ns, text]));
  }
  function unpinNote(text: string) {
    setPinnedNotes((ns) => ns.filter((n) => n !== text));
  }

  function equip(item: Cosmetic) {
    // Read from the render closure rather than a functional updater: the "bench is
    // full" note is a side effect, and StrictMode double-invokes updaters.
    const next = toggleEquip(loadout, item); // click again to remove
    if (next === null) {
      flashNote(`The bench holds ${MAX_EQUIPPED} cosmetics at most.`);
      return;
    }
    setLoadout(next);
  }
  function unequip(defindex: number) {
    setLoadout((l) => l.filter((c) => c.defindex !== defindex));
  }

  function equipSuggestion(items: Cosmetic[], forCls: string | undefined) {
    const token = ++loadToken.current;
    const prev = { cls, loadout };
    const next = benchForSuggestion(prev, items, forCls);
    leavePage(next.cls, query);
    setCls(next.cls);
    setLoadout(next.loadout);
    setAdvisorUndo({ applied: next, prev });
    // The suggestion may come from a conversation saved days ago.
    void refreshShown(next.loadout, token, "Couldn't refresh prices — showing the advisor's copy.");
  }
  function undoAdvisorEquip() {
    if (!advisorUndo) return;
    const { prev } = advisorUndo;
    const token = ++loadToken.current;
    leavePage(prev.cls, query);
    setCls(prev.cls);
    setLoadout(prev.loadout);
    setAdvisorUndo(null);
    // `prev` can be a Load whose own refresh was cut short by the Equip. Never refresh an
    // empty tray: that would replace NO_LOADOUT, which the shared-link loader keys on.
    if (prev.loadout.length > 0) {
      void refreshShown(prev.loadout, token, "Couldn't refresh prices — showing the earlier copy.");
    }
  }
  // The only path that adds a history entry: for a class change, and for opening or
  // leaving an item or region page. The entry being left is settled first (see `leavingPath`), which
  // also flushes a pending ?q= write.
  function pushUrl(target: string) {
    clearTimeout(urlTimer.current);
    writeUrl("replaceState", withPath(location, leavingPath(held, cls, query)));
    writeUrl("pushState", withPath(location, target));
  }
  function changeClass(c: string) {
    if (c === cls) {
      if (isPageLanding(held)) showBench();
      return;
    }
    pushUrl(benchPath(c, query));
    setCls(c);
    // Switching back later must not revive an Undo that would also revert the class.
    setAdvisorUndo(null);
  }
  function showItem(item: Cosmetic) {
    const path = itemPath(item);
    pushUrl(path);
    const c = itemClass(item, cls);
    if (c !== cls) setAdvisorUndo(null);
    setCls(c);
    setQuery("");
    setLanding({ kind: "item", defindex: item.defindex, path, cls: c, name: item.name });
    loadItem(item.defindex, item);
  }
  function showRegion(slug: string) {
    const path = regionPath(slug);
    pushUrl(path);
    setQuery("");
    setLanding({ kind: "region", slug, path, cls, inApp: true });
  }
  function showRegions() {
    // The footer links here from every page, this one included: another entry would make
    // Back seem dead.
    if (held?.kind === "regions") {
      window.scrollTo(0, 0);
      regionsHeadingRef.current?.focus({ preventScroll: true });
      return;
    }
    pushUrl(REGIONS_PATH);
    setQuery("");
    setLanding({ kind: "regions", path: REGIONS_PATH, cls, inApp: true });
  }
  function showBench() {
    pushUrl(benchPath(cls, ""));
    setLanding(null);
    // The link just followed unmounts with the page, which would drop focus to the body.
    // Not the search box: focusing that opens a phone's keyboard.
    classbarRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
  }
  // Called before a search or class change made from an item or region page: those replace the URL,
  // which would make Back skip the page the player was reading.
  function leavePage(c: string, q: string) {
    if (isPageLanding(held) && (c !== cls || q !== "")) pushUrl(benchPath(c, q));
  }
  // An item or region page's own class picker: the URL names no class, so no history entry.
  function changePageClass(c: string) {
    if ((held?.kind !== "item" && held?.kind !== "region") || c === cls) return;
    setCls(c);
    setLanding({ ...held, cls: c });
    setAdvisorUndo(null);
  }
  const undoOffered = canUndoAdvisor(advisorUndo, { cls, loadout });

  function saveCurrent() {
    const name = window.prompt("Name this loadout:", `${cls} build`);
    if (name === null) return;
    saved.save(name, cls, loadout);
  }

  // Open a URL: at mount (state already starts from its view) or on Back/Forward.
  // Setters and refs only, like `loadShared`, since the effects that call it bind the
  // first render's copy.
  function arrive(to: Route, mount: boolean) {
    itemToken.current++;
    const next = initialView(to, mount ? undefined : clsRef.current);
    if (!mount) {
      setCls(next.cls);
      setQuery(next.query);
      setLanding(next.landing);
      setAdvisorUndo(null);
    }
    if (next.badBuild) pinNote("That share link is broken or out of date.");
    if (to.kind === "build") {
      // A link from before /b/: the sync effect moves it there.
      if (new URLSearchParams(location.search).has("build")) {
        writeUrl("replaceState", withoutParam(location, "build"));
      }
      const decoded = decodeLoadout(to.payload);
      if (decoded) loadShared(decoded, buildPath(to.payload));
    } else if (to.kind === "item") {
      loadItem(to.defindex, null);
    }
  }

  // The item page's lookup. `seed` is the copy the page can show meanwhile. Setters and
  // refs only, as `arrive`. An item opened by URL is first held on the class in use; once
  // known, it moves to a class that can wear it, unless the player has left the page.
  function loadItem(defindex: number, seed: Cosmetic | null) {
    const token = ++itemToken.current;
    setItemLoad({ kind: "loading", defindex, item: seed });
    fetchCosmeticDetail(defindex)
      .then((item) => {
        if (token !== itemToken.current) return;
        if (!item) {
          setItemLoad({ kind: "missing", defindex });
          return;
        }
        setItemLoad({ kind: "ready", defindex, item });
        const at = landingRef.current;
        if (at?.kind !== "item" || at.defindex !== defindex || at.name !== null) return;
        const c = itemClass(item, at.cls);
        if (c !== at.cls) setAdvisorUndo(null);
        setCls(c);
        setLanding({ ...at, path: itemPath(item), cls: c, name: item.name });
      })
      .catch(() => {
        if (token === itemToken.current) setItemLoad({ kind: "failed", defindex, item: seed });
      });
  }

  // The shared link's lookup, at arrival and from its failure note's Retry. A result lands
  // only on the bench as it was when the lookup started: an edit made meanwhile wins.
  // Setters and refs only (no `changeClass`, which reads `cls`), so the mount effect can
  // call it without depending on render state. It tracks its own loading flag rather
  // than `status`, which belongs to the cosmetics grid. The URL shows `path` until the
  // bench moves off the build; a null `path` leaves it on the plain bench.
  function loadShared(build: SharedBuild, path: string | null) {
    const base = loadoutRef.current;
    setLanding(path === null ? null : { kind: "build", path, cls: build.cls, loadout: base });
    setCls(build.cls);
    // As `changeClass`: an Undo would also revert the class.
    setAdvisorUndo(null);
    setSharedFailed(null);
    setSharedLoading(true);
    lookupCosmetics(build.defindexes)
      .then(({ items, missing }) => {
        // The player equipped, unequipped, loaded something or switched class while this
        // was in flight, so their edit wins and the link's own notes no longer apply.
        if (loadoutRef.current !== base || clsRef.current !== build.cls) {
          pinNote("Kept your changes. The shared loadout wasn't applied.");
          return;
        }
        setLoadout(items);
        setLanding((l) => (l?.kind === "build" && l.path === path ? { ...l, loadout: items } : l));
        if (missing.length) {
          pinNote(
            `${missing.length} item${missing.length === 1 ? "" : "s"} from this link couldn't be found in the catalog.`
          );
        }
      })
      .catch(() => setSharedFailed({ build, path }))
      .finally(() => setSharedLoading(false));
  }

  async function loadSaved(items: Cosmetic[], savedCls: string) {
    const token = ++loadToken.current; // guards the notes below against a newer Load
    // A saved class can be anything (an imported file, or a row the API saved before it
    // validated classes); an unknown one would leak into the chat prefix, so keep the
    // current class.
    if (CLASSES.includes(savedCls)) {
      leavePage(savedCls, query);
      setCls(savedCls);
    }
    // Show the saved copy at once, then swap in the catalog's current prices and images.
    const shown = items.slice(0, MAX_EQUIPPED);
    setLoadout(shown);
    await refreshShown(shown, token, "Couldn't refresh prices — showing the saved copy.");
  }

  /** Swap a just-shown stored copy for the catalog's current prices and images. */
  async function refreshShown(shown: Cosmetic[], token: number, failNote: string) {
    try {
      const { items: fresh } = await lookupCosmetics(shown.map((c) => c.defindex));
      const { items: merged, dropped } = mergeFresh(shown, fresh);
      // Identity check: an equip/unequip, advisor equip or another Load since replaced
      // the array, and the player's edit wins over the refresh.
      setLoadout((cur) => (cur === shown ? merged : cur));
      setAdvisorUndo((u) => rebaseAdvisorUndo(u, shown, merged));
      if (token === loadToken.current && dropped) {
        flashNote(
          `${dropped} item${dropped === 1 ? "" : "s"} in this loadout ${dropped === 1 ? "is" : "are"} no longer in the catalog.`
        );
      }
    } catch {
      if (token === loadToken.current) {
        flashNote(failNote);
      }
    }
  }

  function renameSaved(id: string, current: string) {
    const name = window.prompt("Rename loadout:", current);
    if (name === null) return;
    saved.rename(id, name);
  }

  function deleteSaved(id: string, name: string) {
    if (window.confirm(`Delete "${name}"?`)) saved.remove(id);
  }

  async function shareSaved(savedCls: string, items: Cosmetic[]) {
    const url = shareUrl(savedCls, items);
    try {
      await navigator.clipboard.writeText(url);
      flashNote("Link copied!");
    } catch {
      pinNote(`Couldn't copy. Here's the link: ${url}`);
    }
  }

  function saveBlob(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), EXPORT_URL_LIFETIME_MS);
  }

  function exportLoadouts() {
    saveBlob(new Blob([saved.exportJson()], { type: "application/json" }), "tf2-loadouts.json");
  }

  async function downloadImage() {
    unpinNote(IMAGE_FAILED_NOTE);
    unpinNote(IMAGE_PARTIAL_NOTE);
    // Passing notes, not pinned: they describe this tray and class, which may change.
    const drawn = imageItems(cls, loadout);
    if (drawn.length === 0) {
      flashNote(IMAGE_NONE_FIT_NOTE);
      return;
    }
    // Fixed before the await, so switching class mid-request can't rename the file.
    const path = imagePath(cls, drawn);
    const filename = imageFilename(cls);
    const leftOut = drawn.length < loadout.length;
    setImageBusy(true);
    try {
      const { blob, complete } = await fetchLoadoutImage(path);
      saveBlob(blob, filename);
      if (leftOut) flashNote(IMAGE_LEFT_OUT_NOTE);
      if (!complete) pinNote(IMAGE_PARTIAL_NOTE);
    } catch {
      pinNote(IMAGE_FAILED_NOTE);
    } finally {
      setImageBusy(false);
    }
  }

  async function handleSignOut() {
    setAuthNote("");
    setSigningOut(true);
    // A new key as well as the unmount: the panel that comes back is a fresh one even
    // if React folds the unmount and remount into one render.
    setChatEpoch((n) => n + 1);
    const token = meToken.current;
    const signedOut = await signOutAndForget();
    setSigningOut(false);
    if (!signedOut) {
      // Another tab's Sign out already cleared the cookie and showed it here.
      if (token !== meToken.current) return;
      setAuthNote(
        "Couldn't sign out, so you may still be signed in. Your advisor key and chat were cleared from this tab. Check your connection and try again."
      );
      return;
    }
    showSignedOut();
  }

  function onImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-importing the same file
    if (!file) return;
    file
      .text()
      .then((text) => saved.importJson(text))
      .catch(() => flashNote("Couldn't read that file."));
  }

  const page = held?.kind === "item" ? loadFor(itemLoad, held.defindex) : null;
  const benchFailed = status === BENCH_UNREACHABLE || (matrixFailed && !matrix);
  const listReady = status === "" && listed?.cls === cls && listed.query === query;
  const benchReady = listReady && matrix !== null;
  const retryApi = () => setApiRetry((n) => n + 1);

  return (
    <div className="app">
      <header className="masthead">
        <h1>
          TF2 <span className="co">Loadout</span> Assistant
        </h1>
        <div className="masthead-side">
          <span className="tagline">Try it on before you trade for it</span>
          {me ? (
            <div className="steam-identity">
              {me.avatar && <img className="steam-avatar" src={me.avatar} alt="" />}
              <span className="steam-persona">{me.persona ?? "Steam user"}</span>
              <button className="steam-signout" onClick={handleSignOut} disabled={signingOut}>
                {signingOut ? "Signing out…" : "Sign out"}
              </button>
            </div>
          ) : (
            <a className="steam-signin" href={steamLoginUrl()} title="We only ever see your SteamID.">
              <img src="/steam/sits_01.png" width={180} height={35} alt="Sign in through Steam" />
            </a>
          )}
        </div>
        {authNote && (
          <p className="auth-note" role="alert">
            {authNote}
          </p>
        )}
        {signInFailed(signIn) && (
          <p className="auth-note" role="alert">
            Couldn't check whether you're signed in.{" "}
            <button type="button" onClick={recheckSignIn} disabled={signInRechecking(signIn)}>
              {signInRechecking(signIn) ? "Checking…" : "Retry"}
            </button>
          </p>
        )}
      </header>

      <div className="bench">
        <section>
          <div className="classbar" ref={classbarRef}>
            {CLASSES.map((c) => (
              <button
                key={c}
                className="class-chip"
                aria-pressed={c === cls}
                onClick={() => changeClass(c)}
              >
                <img className="class-icon" src={`/classes/${c.toLowerCase()}.png`} alt="" />
                {c}
              </button>
            ))}
          </div>

          <div className="toolbar">
            <input
              className="search"
              placeholder={`Search ${cls} cosmetics…`}
              value={query}
              onChange={(e) => {
                leavePage(cls, e.target.value);
                setQuery(e.target.value);
              }}
            />
          </div>

          {!isPageLanding(held) && (
            <FilterBar
              state={filters}
              onChange={setFilters}
              ownedEnabled={canFilterOwned}
              ownedDisabledReason={ownedDisabledReason(backpack)}
              onReloadOwned={backpack.kind === "signed_out" ? undefined : reloadBackpack}
              ownedBusy={backpackBusy(backpack)}
              ownedFailed={backpackFailed(backpack)}
              ownedRefreshFailed={backpackRefreshFailed(backpack)}
            />
          )}

          {page ? (
            <ItemPage
              key={page.defindex}
              load={page}
              cls={cls}
              loadout={loadout}
              others={cosmetics}
              othersStatus={benchFailed ? "failed" : benchReady ? "ready" : "loading"}
              matrix={matrix}
              equipped={equippedIds.has(page.defindex)}
              onEquip={equip}
              onOpen={showItem}
              onClass={changePageClass}
              onRegion={showRegion}
              onBench={showBench}
              onRetryItem={() =>
                loadItem(page.defindex, page.kind === "failed" ? page.item : null)
              }
              onRetryBench={retryApi}
            />
          ) : held?.kind === "regions" ? (
            <RegionIndex
              headingRef={regionsHeadingRef}
              cls={cls}
              inApp={held.inApp}
              regions={regions}
              failed={regionsFailed}
              onRegion={showRegion}
              onBench={showBench}
              onRetry={retryApi}
            />
          ) : held?.kind === "region" ? (
            <RegionPage
              key={held.slug}
              slug={held.slug}
              cls={cls}
              inApp={held.inApp}
              regions={regions}
              failed={regionsFailed}
              cosmetics={cosmetics}
              listStatus={
                status === BENCH_UNREACHABLE ? "failed" : listReady ? "ready" : "loading"
              }
              onRegion={showRegion}
              onRegions={showRegions}
              onOpen={showItem}
              onClass={changePageClass}
              onBench={showBench}
              onRetry={retryApi}
            />
          ) : status === BENCH_UNREACHABLE ? (
            <p className="status error" role="alert">
              {status}{" "}
              <button type="button" onClick={retryApi}>
                Retry
              </button>
            </p>
          ) : status ? (
            <p className="status">{status}</p>
          ) : entries.length === 0 ? (
            <p className="status">No cosmetics match these filters.</p>
          ) : (
            <div className="grid">
              {entries.map(({ item: c, dimmed, clashesWith }) => (
                <div
                  key={c.defindex}
                  className={[
                    "cell",
                    equippedIds.has(c.defindex) ? "selected" : "",
                    dimmed ? "dimmed" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                >
                  <div className="thumb">
                    {equippedIds.has(c.defindex) && <span className="equipped-tick">✓</span>}
                    {c.image_url && <img src={c.image_url} alt="" loading="lazy" />}
                  </div>
                  <div className="name">
                    <button
                      type="button"
                      className="cell-equip"
                      aria-pressed={equippedIds.has(c.defindex)}
                      aria-describedby={clashesWith.length > 0 ? `clash-${c.defindex}` : undefined}
                      onClick={() => equip(c)}
                      title={equippedIds.has(c.defindex) ? "Remove from loadout" : "Add to loadout"}
                    >
                      {c.name}
                    </button>
                  </div>
                  {clashesWith.length > 0 && (
                    <div className="clash-badge" id={`clash-${c.defindex}`}>
                      clashes with {clashesWith.join(", ")}
                    </div>
                  )}
                  <div className="regions">
                    {c.equip_regions.map((r) => (
                      <span key={r} className="region">
                        {r}
                      </span>
                    ))}
                  </div>
                  <div className="meta">
                    <span className={c.price ? "price" : "price none"}>
                      {c.price ? formatPrice(c.price) : "unpriced"}
                    </span>
                    <span className="cell-links">
                      <a
                        className="bptf"
                        href={itemPath(c)}
                        aria-label={`${c.name} details`}
                        onClick={(e) => {
                          if (!isPlainClick(e)) return;
                          e.preventDefault();
                          showItem(c);
                        }}
                      >
                        Details
                      </a>
                      <a
                        className="bptf"
                        href={backpackUrl(c.name)}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`${c.name} on backpack.tf`}
                      >
                        bp.tf ↗
                      </a>
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <aside className="tray">
          <h2>Loadout</h2>
          {loadout.length === 0 ? (
            <p className="empty">
              {sharedLoading
                ? "Loading shared loadout…"
                : "Click a cosmetic to equip it. Conflicts get stamped here."}
            </p>
          ) : (
            <>
              <div className="equipped">
                {loadout.map((c) => (
                  <div
                    key={c.defindex}
                    className={clashing.has(c.defindex) ? "slot clash" : "slot"}
                  >
                    {c.image_url && <img src={c.image_url} alt="" />}
                    <span className="slot-name">{c.name}</span>
                    <button
                      className="remove"
                      aria-label={`Remove ${c.name}`}
                      onClick={() => unequip(c.defindex)}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>

              {conflicts.length > 0 && (
                <div className="stamp">
                  Incompatible
                  <small>
                    {conflicts.length} clash{conflicts.length > 1 ? "es" : ""} — items
                    share an equip region and can't be worn together.
                  </small>
                </div>
              )}

              <div className="totals">
                <span className="label">Est. value</span>
                <span className="sum">{formatLoadoutTotal(loadout)}</span>
              </div>

              <a
                className="handoff"
                href="https://loadout.tf/"
                target="_blank"
                rel="noopener noreferrer"
              >
                See it in 3D ↗
              </a>

              <div className="loadout-actions">
                <button className="save-btn" onClick={saveCurrent} disabled={savedLocked}>
                  Save loadout
                </button>
                <button
                  className="share-btn"
                  onClick={() => shareSaved(cls, loadout)}
                >
                  Share ↗
                </button>
              </div>
              <div className="loadout-actions">
                <button className="share-btn" onClick={downloadImage} disabled={imageBusy}>
                  {imageBusy ? "Drawing…" : "Download image"}
                </button>
              </div>
            </>
          )}

          {shareNote && <p className="share-note">{shareNote}</p>}
          {undoOffered && (
            <p className="share-note" role="status">
              Equipped the advisor's pick.{" "}
              <button onClick={undoAdvisorEquip}>Undo</button>{" "}
              <button onClick={() => setAdvisorUndo(null)} aria-label="Dismiss">
                ✕
              </button>
            </p>
          )}
          {sharedFailed && (
            <p className="share-note" role="alert">
              Couldn't load the shared loadout.{" "}
              {loadout.length === 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    const { build, path } = sharedFailed;
                    // From an item or region page, land on the plain bench: a pushed build entry
                    // would reload over the tray on a later Forward.
                    if (isPageLanding(held)) {
                      pushUrl(benchPath(build.cls, ""));
                      loadShared(build, null);
                    } else {
                      loadShared(build, path);
                    }
                  }}
                >
                  Retry
                </button>
              ) : (
                "Empty the tray to retry."
              )}{" "}
              <button onClick={() => setSharedFailed(null)} aria-label="Dismiss">
                ✕
              </button>
            </p>
          )}
          {pinnedNotes.map((text) => (
            <p key={text} className="share-note">
              {text}{" "}
              <button onClick={() => unpinNote(text)} aria-label="Dismiss">
                ✕
              </button>
            </p>
          ))}

          <section className="saved">
            <div className="saved-head">
              <h3>Saved loadouts</h3>
              <div className="saved-io">
                <button
                  onClick={exportLoadouts}
                  title="Download all as JSON"
                  disabled={savedLocked}
                >
                  Export
                </button>
                <button
                  onClick={() => importRef.current?.click()}
                  title="Import from JSON"
                  disabled={savedLocked}
                >
                  Import
                </button>
                <input
                  ref={importRef}
                  type="file"
                  accept="application/json"
                  hidden
                  onChange={onImportFile}
                />
              </div>
            </div>

            {saved.message && (
              <p
                className={saved.message.kind === "error" ? "saved-note error" : "saved-note"}
                role={saved.message.kind === "error" ? "alert" : "status"}
              >
                {saved.message.text}{" "}
                <button onClick={saved.dismissMessage} aria-label="Dismiss">
                  ✕
                </button>
              </p>
            )}

            {saved.status === "loading" ? (
              <p className="status">Loading your saved loadouts…</p>
            ) : saved.status === "error" ? (
              <p className="saved-note error" role="alert">
                Couldn't load the loadouts saved to your Steam account.{" "}
                <button onClick={saved.retry}>Retry</button>
              </p>
            ) : saved.loadouts.length === 0 ? (
              <p className="empty">No saved loadouts yet.</p>
            ) : (
              <ul className="saved-list">
                {saved.loadouts.map((l) => (
                  <li key={l.id} className="saved-item">
                    <div className="saved-meta">
                      <span className="saved-name">{l.name}</span>
                      <small>
                        {l.cls} · {l.items.length} item
                        {l.items.length === 1 ? "" : "s"}
                        {l.unavailable ? ` · ${l.unavailable} unavailable` : ""}
                      </small>
                    </div>
                    <div className="saved-buttons">
                      <button onClick={() => loadSaved(l.items, l.cls)}>Load</button>
                      <button onClick={() => shareSaved(l.cls, l.items)}>Share</button>
                      <button
                        onClick={() => renameSaved(l.id, l.name)}
                        disabled={savedLocked}
                      >
                        Rename
                      </button>
                      <button
                        className="danger"
                        onClick={() => deleteSaved(l.id, l.name)}
                        disabled={savedLocked}
                      >
                        Delete
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {chatAvailable && signInSettled(signIn) && !signingOut && (
            <ChatPanel
              key={chatEpoch}
              viewer={steamId}
              cls={cls}
              loadout={loadout}
              onEquip={equipSuggestion}
            />
          )}
        </aside>
      </div>

      <footer className="site-footer">
        <p>
          <AppLink href={REGIONS_PATH} onFollow={showRegions}>
            Equip regions
          </AppLink>
        </p>
        <a
          className="source-badge"
          href="https://github.com/yusufaf/tf2-loadout-assistant"
          target="_blank"
          rel="noopener noreferrer"
        >
          <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16">
            <path
              fill="currentColor"
              d="M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656"
            />
          </svg>
          Source on GitHub
        </a>
        <p>
          Class icons and item summaries from the{" "}
          <a href="https://wiki.teamfortress.com/" target="_blank" rel="noopener noreferrer">
            Official TF2 Wiki
          </a>
          , licensed{" "}
          <a
            href="https://creativecommons.org/licenses/by-nc-sa/3.0/"
            target="_blank"
            rel="noopener noreferrer"
          >
            CC BY-NC-SA 3.0
          </a>
          . Pricing data from{" "}
          <a href="https://backpack.tf/" target="_blank" rel="noopener noreferrer">
            backpack.tf
          </a>
          . Item and backpack data via the{" "}
          <a href="https://steamcommunity.com/dev" target="_blank" rel="noopener noreferrer">
            Steam Web API
          </a>
          .
        </p>
        <p>
          Team Fortress 2 and all related item images are trademarks of{" "}
          <a href="https://www.valvesoftware.com/" target="_blank" rel="noopener noreferrer">
            Valve Corporation
          </a>
          . This is an unofficial fan project, not affiliated with or endorsed by Valve. Powered by{" "}
          <a href="https://store.steampowered.com/" target="_blank" rel="noopener noreferrer">
            Steam
          </a>
          .
        </p>
      </footer>
    </div>
  );
}
