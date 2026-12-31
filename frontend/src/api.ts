import type { ConflictMatrix } from "./conflicts";
import type { LlmKey } from "./llmKey";

export interface Price {
  currency: string;
  value: number;
  value_high: number | null;
  /** Normalized to refined metal for sort/budget comparisons; null when the currency
   * (hat, usd) has no ref equivalent. */
  ref_value: number | null;
  /** When backpack.tf last changed this price, unix seconds. Loadouts saved in the
   * browser don't carry it. */
  last_update?: number | null;
}

export interface Cosmetic {
  defindex: number;
  name: string;
  equip_regions: string[];
  used_by_classes: string[];
  item_slot: string | null;
  image_url: string | null;
  price: Price | null;
  paintable: boolean;
  holiday_restriction: string | null;
  styles: string[];
}

/** `GET /cosmetics/{defindex}` only: lists leave the description out. */
export interface CosmeticDetail extends Cosmetic {
  description: string | null;
}

export interface Conflict {
  a: number;
  b: number;
  regions: string[];
}

// Every request is a same-origin path: prod serves the built frontend from the API
// itself, and the dev proxy (vite.config.ts) forwards the API prefixes to :8000. That
// is required for the Steam sign-in cookie (SameSite=Lax) to ride along, and it is
// all the CSP's connect-src 'self' allows.

const COSMETICS_TIMEOUT_MS = 30_000;

/** A class's whole catalog. Throws on a network error, a non-2xx, or no complete answer
 * within `COSMETICS_TIMEOUT_MS` (a `TimeoutError`), so the bench shows "Can't reach the
 * bench" with a Retry and never an empty catalog. The bound covers the body download
 * too, so it is sized against the payload rather than copied from the 10 s probes: the
 * largest class measured ~52 KB compressed, ~260 KB uncompressed, a few seconds on Slow
 * 3G. */
export async function fetchCosmetics(usedBy: string, q: string): Promise<Cosmetic[]> {
  // limit=0 means "everything": filtering happens client-side, so a truncated page
  // would silently hide items the user has filtered down to.
  const params = new URLSearchParams({ used_by: usedBy, limit: "0" });
  if (q) params.set("q", q);
  const res = await fetch(`/cosmetics?${params}`, {
    signal: AbortSignal.timeout(COSMETICS_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`cosmetics ${res.status}`);
  return (await res.json()).items;
}

const CONFLICT_MATRIX_TIMEOUT_MS = 10_000;

/** The cross-region conflict matrix. Static, so fetch it once and keep it. Throws on a
 * network error, a non-2xx or no answer within `CONFLICT_MATRIX_TIMEOUT_MS`. */
export async function fetchConflictMatrix(): Promise<ConflictMatrix> {
  const res = await fetch("/equip-conflicts", {
    signal: AbortSignal.timeout(CONFLICT_MATRIX_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`equip-conflicts ${res.status}`);
  return (await res.json()).matrix;
}

export interface EquipRegion {
  slug: string;
  label: string;
  total: number;
  /** How many each class can wear; a class that can wear none is left out. */
  classes: Record<string, number>;
  /** Slugs of the other regions it can't be combined with. */
  blocks: string[];
  summary: string;
}

export interface EquipRegions {
  summary: string;
  regions: EquipRegion[];
}

const EQUIP_REGIONS_TIMEOUT_MS = 10_000;

/** What the region pages say. Static, so fetch it once and keep it. Throws on a network
 * error, a non-2xx or no answer within `EQUIP_REGIONS_TIMEOUT_MS`. */
export async function fetchEquipRegions(): Promise<EquipRegions> {
  const res = await fetch("/equip-regions", {
    signal: AbortSignal.timeout(EQUIP_REGIONS_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`equip-regions ${res.status}`);
  return res.json();
}

const COSMETIC_ITEM_TIMEOUT_MS = 10_000;

/** One item, re-resolved for an advisor chip. Throws on a network error, a non-2xx, or
 * no complete answer within `COSMETIC_ITEM_TIMEOUT_MS` (a `TimeoutError`), and
 * `ChatPanel` drops that chip rather than holding the reply back. A single item
 * measured ~0.4 KB, so it gets the probes' 10 s rather than the catalog's 30 s; a
 * reply's chips are fetched in parallel, so a reply waits at most about this long. */
export async function fetchCosmetic(defindex: number): Promise<Cosmetic> {
  const res = await fetch(`/cosmetics/${defindex}`, {
    signal: AbortSignal.timeout(COSMETIC_ITEM_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`cosmetic ${res.status}`);
  return res.json();
}

/** The item page's read. Null only when the catalog doesn't have the item (404); any
 * other failure throws, so an outage never reads as "no such item". */
export async function fetchCosmeticDetail(defindex: number): Promise<CosmeticDetail | null> {
  const res = await fetch(`/cosmetics/${defindex}`, {
    signal: AbortSignal.timeout(COSMETIC_ITEM_TIMEOUT_MS),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`cosmetic ${res.status}`);
  return res.json();
}

export interface Lore {
  /** The wiki page's title, after redirects. */
  title: string | null;
  summary: string;
}

const LORE_TIMEOUT_MS = 10_000;

/** The TF2 Wiki's summary of an item, or null when the wiki has none (404). Throws when
 * that isn't known: a network error, a wiki outage (502), a rate limit, or no answer
 * within `LORE_TIMEOUT_MS`, which sits above the server's own 8 s bound. */
export async function fetchLore(defindex: number): Promise<Lore | null> {
  const res = await fetch(`/lore/${defindex}`, { signal: AbortSignal.timeout(LORE_TIMEOUT_MS) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`lore ${res.status}`);
  return res.json();
}

/** Mirrors `MAX_COSMETIC_LOOKUP` in api.py: a bigger POST 422s, so lookups are chunked. */
export const MAX_COSMETIC_LOOKUP = 500;

const LOOKUP_TIMEOUT_MS = 30_000;

/** Resolve many defindexes in one request per chunk. `missing` lists the ones the
 * catalog doesn't have. Throws on a network error, a non-2xx, or no complete answer
 * within `LOOKUP_TIMEOUT_MS` (a `TimeoutError`) for any chunk, so callers land on their
 * failure path and never on a partial or "all missing" result. The bound covers the body
 * download too, so it is sized against the payload: a full 500-defindex chunk measured
 * ~42 KB compressed, ~210 KB uncompressed, no bigger than the catalog
 * `COSMETICS_TIMEOUT_MS` was sized for. */
export async function lookupCosmetics(
  defindexes: number[]
): Promise<{ items: Cosmetic[]; missing: number[] }> {
  const unique = [...new Set(defindexes)];
  if (unique.length === 0) return { items: [], missing: [] };
  const chunks: number[][] = [];
  for (let i = 0; i < unique.length; i += MAX_COSMETIC_LOOKUP) {
    chunks.push(unique.slice(i, i + MAX_COSMETIC_LOOKUP));
  }
  const results = await Promise.all(
    chunks.map(async (chunk) => {
      const res = await fetch("/cosmetics/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ defindexes: chunk }),
        signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`lookup ${res.status}`);
      return (await res.json()) as { items: Cosmetic[]; missing: number[] };
    })
  );
  return {
    items: results.flatMap((r) => r.items),
    missing: results.flatMap((r) => r.missing),
  };
}

export async function fetchConflicts(defindexes: number[]): Promise<Conflict[]> {
  if (defindexes.length < 2) return [];
  const res = await fetch("/loadout/conflicts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ defindexes }),
  });
  if (!res.ok) throw new Error(`conflicts ${res.status}`);
  return (await res.json()).conflicts;
}

/** The API is up but the chat service failed to build, so the panel should stay hidden. */
export class ChatUnavailableError extends Error {}

/** The turn never reached the model because the player's key was missing, for a
 * provider the server doesn't know, or rejected by the provider itself (401). The
 * one error the panel answers by reopening the key form. */
export class LlmKeyError extends Error {}

/** The server refused the turn as too frequent (429, with Retry-After), or too many
 * turns were already in flight from this player or the whole site (429, without). */
export class RateLimitedError extends Error {
  readonly retryAfterSeconds: number | null;

  constructor(retryAfterSeconds: number | null) {
    super("rate limited");
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** The server couldn't read the transcript we sent back (422). The transcript is kept
 * across reloads, so one written by an older build can go stale; a fresh conversation
 * is the fix. */
export class ChatHistoryRejectedError extends Error {}

export interface ChatProvider {
  id: string;
  label: string;
  /** The one fixed model this provider is used with; shown, not editable. */
  model: string;
  /** Where this provider issues API keys. */
  keys_url: string;
  pricing_url: string;
  /** How using this provider is billed; shown under the dropdown. */
  note: string;
}

/** The dropdown's contents come from the server's allowlist so the two can't drift.
 * `[]` on failure: the form still renders, the player just can't pick anything. */
export async function fetchChatProviders(): Promise<ChatProvider[]> {
  try {
    const res = await fetch("/chat/providers");
    if (!res.ok) return [];
    return (await res.json()).providers ?? [];
  } catch {
    return [];
  }
}

/** The key travels in headers, never the body: the body is the transcript, which
 * the client keeps and resends, and nothing in it should ever be worth stealing. */
function chatHeaders(llm: LlmKey): Record<string, string> {
  return {
    "Content-Type": "application/json",
    "X-LLM-Provider": llm.provider,
    "X-LLM-API-Key": llm.apiKey,
  };
}

async function throwForChatStatus(res: Response): Promise<void> {
  if (res.status === 503) throw new ChatUnavailableError("chat not configured");
  if (res.status === 401) throw new LlmKeyError("llm key rejected or missing");
  if (res.status === 429) {
    const retryAfter = Number(res.headers.get("retry-after"));
    throw new RateLimitedError(retryAfter > 0 ? retryAfter : null);
  }
  // Only the server's own history check means "start over"; a request-body 422 from
  // Pydantic would make that advice throw away a valid conversation.
  if (res.status === 422) {
    const body = await res.json().catch(() => null);
    if (body?.detail === "malformed chat history") {
      throw new ChatHistoryRejectedError("chat history rejected");
    }
  }
  if (!res.ok) throw new Error(`chat ${res.status}`);
}

export async function fetchChatAvailable(): Promise<boolean> {
  try {
    const res = await fetch("/healthz");
    if (!res.ok) return false;
    return Boolean((await res.json()).chat);
  } catch {
    return false;
  }
}

export interface Me {
  signed_in: boolean;
  steam_id?: string;
  persona?: string | null;
  avatar?: string | null;
}

const AUTH_ME_TIMEOUT_MS = 10_000;

/** Probes sign-in state. Null means the probe couldn't tell: a network error, no answer
 * within `AUTH_ME_TIMEOUT_MS`, a non-2xx, or a body that isn't a sign-in answer. The
 * caller shows that as "couldn't check" and never as signed in. The API's own "auth
 * not configured" 503 is a real answer (nobody can be signed in on that deploy), the
 * same split as `fetchLoadouts`. Never throws. */
export async function fetchMe(): Promise<Me | null> {
  let res: Response;
  try {
    res = await fetch("/auth/me", { signal: AbortSignal.timeout(AUTH_ME_TIMEOUT_MS) });
  } catch {
    return null;
  }
  if (res.status === 503) {
    // Matches api.py's /auth/me 503 detail; any other 503 is a proxy, not a config signal.
    const body = await res.json().catch(() => null);
    return body?.detail === "auth service unavailable" ? { signed_in: false } : null;
  }
  if (!res.ok) return null;
  try {
    const body = await res.json();
    return typeof body?.signed_in === "boolean" ? body : null;
  } catch {
    return null;
  }
}

export function steamLoginUrl(): string {
  return "/auth/steam/login";
}

const SIGN_OUT_TIMEOUT_MS = 10_000;

/** Throws on a network error, any non-2xx, or no answer within `SIGN_OUT_TIMEOUT_MS`
 * (a `TimeoutError`): either way the session cookie may not have been cleared, so the
 * caller must not show the player as signed out. The bound is what lets a hung logout
 * end in the caller's failure path instead of leaving sign-out stuck. */
export async function signOut(): Promise<void> {
  const res = await fetch("/auth/logout", {
    method: "POST",
    signal: AbortSignal.timeout(SIGN_OUT_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`logout ${res.status}`);
}

const LOADOUT_IMAGE_TIMEOUT_MS = 30_000;

/** The PNG at `path` (see `imagePath`). `complete` is false when the server drew it
 * without some icons (Steam's CDN didn't answer in time): still worth saving, but the
 * player should know. Throws on a network error, a non-2xx (a 429 included) or no
 * answer within `LOADOUT_IMAGE_TIMEOUT_MS`. */
export async function fetchLoadoutImage(
  path: string
): Promise<{ blob: Blob; complete: boolean }> {
  const res = await fetch(path, { signal: AbortSignal.timeout(LOADOUT_IMAGE_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`loadout image ${res.status}`);
  return { blob: await res.blob(), complete: res.headers.get("x-image-complete") !== "0" };
}

export type InventoryStatus = "ok" | "private" | "not_found" | "error";

export interface Inventory {
  status: InventoryStatus;
  defindexes: number[];
  fetched_at: number;
}

/** Null means the read failed: signed out (401), refresh rate-limited (429),
 * unconfigured (503), or a network error. The caller shows that as a failed state with
 * a Retry, never as still loading or as owning nothing. */
export async function fetchInventory(refresh = false): Promise<Inventory | null> {
  try {
    const params = refresh ? "?refresh=1" : "";
    const res = await fetch(`/me/inventory${params}`);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export interface LoadoutRecord {
  id: string;
  name: string;
  cls: string;
  defindexes: number[];
  created_at: number;
  updated_at: number;
}

/** The API is up but saved loadouts aren't configured on this deploy (503), so the
 * caller keeps the localStorage store -- not an error the player needs to act on. */
export class LoadoutsUnavailableError extends Error {}

const LOADOUTS_TIMEOUT_MS = 30_000;

/** Throws `LoadoutsUnavailableError` on the "not configured" 503 (a deploy without
 * DynamoDB, see .env.example); null on any other failure (signed out, network, a
 * transient API error, no complete answer within `LOADOUTS_TIMEOUT_MS`), which
 * `remoteLoadouts.loadAll` turns into a thrown load failure the UI shows with a Retry.
 * The bound covers the body download too, and nothing caps how many loadouts an account
 * keeps: one is at most ~340 B of JSON, so 1,000 (~330 KB uncompressed, ~60 KB
 * compressed) is about the catalog `COSMETICS_TIMEOUT_MS` was sized for. */
export async function fetchLoadouts(): Promise<LoadoutRecord[] | null> {
  let res: Response;
  try {
    res = await fetch("/me/loadouts", {
      signal: AbortSignal.timeout(LOADOUTS_TIMEOUT_MS),
    });
  } catch {
    return null;
  }
  if (res.status === 503) {
    // Matches api.py's /me/loadouts 503 detail. Any other 503 (say a proxy with no
    // machine up) is a load failure, not a config signal -- otherwise a signed-in
    // player's saves would silently land in localStorage.
    const body = await res.json().catch(() => null);
    if (body?.detail === "loadouts service unavailable") {
      throw new LoadoutsUnavailableError("loadouts not configured");
    }
    return null;
  }
  if (!res.ok) return null;
  try {
    return (await res.json()).loadouts;
  } catch {
    return null;
  }
}

const LOADOUT_WRITE_TIMEOUT_MS = 10_000;

/** A saved-loadout write got no complete answer: a network error, no answer within
 * `LOADOUT_WRITE_TIMEOUT_MS`, a 2xx whose body didn't arrive or parse, or (create only)
 * a 5xx. It may still have landed, so the caller re-reads the list instead of saying it
 * failed. */
export class LoadoutWriteUnconfirmedError extends Error {}

async function sendLoadoutWrite(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(path, {
      ...init,
      signal: AbortSignal.timeout(LOADOUT_WRITE_TIMEOUT_MS),
    });
  } catch (e) {
    throw new LoadoutWriteUnconfirmedError("loadout write unconfirmed", { cause: e });
  }
}

async function readWrittenRecord(res: Response): Promise<LoadoutRecord> {
  try {
    return await res.json();
  } catch (e) {
    throw new LoadoutWriteUnconfirmedError("loadout write unconfirmed", { cause: e });
  }
}

/** The three writes throw `LoadoutWriteUnconfirmedError` when they can't tell whether
 * the write landed, and a plain `Error` when the server answered that it didn't. Each
 * request and response is one loadout (~340 B), the `/auth/me` / logout size class, and
 * the server does one or two DynamoDB calls, hence 10 s. Create also reads a 5xx as
 * unconfirmed: the app's 502 can follow a PutItem that landed, and a repeated POST makes
 * a second row. A rename or delete is safe to repeat, so any non-2xx there is plain.
 * The server ends each write within ~8 s of receiving it (loadouts.py's botocore bounds,
 * checked against this constant by tests/test_loadouts.py). */
export async function createLoadout(
  name: string,
  cls: string,
  defindexes: number[]
): Promise<LoadoutRecord> {
  const res = await sendLoadoutWrite("/me/loadouts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, cls, defindexes }),
  });
  if (res.status >= 500) throw new LoadoutWriteUnconfirmedError(`loadouts ${res.status}`);
  if (!res.ok) throw new Error(`loadouts ${res.status}`);
  return readWrittenRecord(res);
}

export async function updateLoadout(
  id: string,
  patch: { name?: string; cls?: string; defindexes?: number[] }
): Promise<LoadoutRecord> {
  const res = await sendLoadoutWrite(`/me/loadouts/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error(`loadouts ${res.status}`);
  return readWrittenRecord(res);
}

export async function deleteLoadout(id: string): Promise<void> {
  const res = await sendLoadoutWrite(`/me/loadouts/${id}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new Error(`loadouts ${res.status}`);
}

/**
 * Longest message the chat box accepts. The API caps `message` at 2000
 * (`MAX_MESSAGE_CHARS` in `api.py`) and `ChatPanel` prepends `[Current class: ...]\n`
 * (at most 27 characters for a real class name).
 */
export const MAX_MESSAGE_CHARS = 1900;

/** One newline-delimited JSON line from /chat/stream. */
export interface ChatStreamEvent {
  kind: "tool" | "final" | "error";
  name?: string;
  message?: string;
  suggested_defindexes?: number[];
  conflicts?: Conflict[];
  history?: unknown[];
  /** On `final`: the SteamID this turn ran as, or null when signed out. */
  steam_id?: string | null;
  detail?: string;
  /** Set on an `error` event the player can fix themselves: the provider said 401. */
  code?: "bad_key";
}

/**
 * Stream a chat turn, invoking `onEvent` per line.
 *
 * Once the response starts, failures arrive as an `error` event rather than an HTTP
 * status, since the status is already sent by then.
 *
 * Aborting `signal` rejects with an `AbortError`, from `fetch` itself or from a pending
 * `read()`; closing the connection is also what stops the turn on the server.
 */
export async function streamChat(
  message: string,
  history: unknown[],
  equipped: number[],
  llm: LlmKey,
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch("/chat/stream", {
    method: "POST",
    headers: chatHeaders(llm),
    body: JSON.stringify({ message, history, equipped }),
    signal,
  });
  await throwForChatStatus(res);
  if (!res.body) throw new Error(`chat ${res.status}`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    // A chunk can split a line, so only parse up to the last newline.
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim()) onEvent(JSON.parse(line));
    }
  }
  if (buffer.trim()) onEvent(JSON.parse(buffer));
}

const CURRENCY_LABEL: Record<string, string> = {
  metal: "ref",
  keys: "keys",
  key: "key",
  hat: "hat",
  usd: "USD",
};

export function formatPrice(p: Price): string {
  const unit = CURRENCY_LABEL[p.currency] ?? p.currency;
  const lo = +p.value.toFixed(2);
  return p.value_high ? `${lo}–${+p.value_high.toFixed(2)} ${unit}` : `${lo} ${unit}`;
}

/** The tray's estimated value: every `ref_value` summed into one ref figure, plus a
 * count of items it can't include (no price, or a hat/USD price with no ref rate). */
export function formatLoadoutTotal(items: Cosmetic[]): string {
  let sum = 0;
  let known = 0;
  for (const it of items) {
    const ref = it.price?.ref_value;
    if (ref == null) continue;
    sum += ref;
    known++;
  }
  const unknown = items.length - known;
  const parts: string[] = [];
  if (known > 0) {
    parts.push(formatPrice({ currency: "metal", value: sum, value_high: null, ref_value: sum }));
  }
  if (unknown > 0) parts.push(`${unknown} unknown`);
  return parts.join(" + ") || "—";
}

// backpack.tf overview page — quality-agnostic, keyed on item name.
export function backpackUrl(name: string): string {
  return `https://backpack.tf/overview/${encodeURIComponent(name)}`;
}

export function wikiUrl(title: string): string {
  return `https://wiki.teamfortress.com/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;
}
