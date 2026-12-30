import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { backpackUrl, fetchLore, formatPrice, wikiUrl, type Cosmetic, type Lore } from "./api";
import { CLASSES } from "./classes";
import type { ConflictMatrix } from "./conflicts";
import {
  PAIRS_SHOWN,
  conflictSentence,
  emptyPairsNote,
  isPlainClick,
  pairings,
  priceAge,
  trayClashes,
  type ItemLoad,
} from "./itemDetail";
import { benchPath, itemPath } from "./routes";

/** A same-app link: a plain click stays in the app, anything else is the browser's. */
function AppLink({
  href,
  onFollow,
  children,
}: {
  href: string;
  onFollow: () => void;
  children: ReactNode;
}) {
  function follow(e: MouseEvent) {
    if (!isPlainClick(e)) return;
    e.preventDefault();
    onFollow();
  }
  return (
    <a href={href} onClick={follow}>
      {children}
    </a>
  );
}

type LoreState = { kind: "loading" } | { kind: "failed" } | { kind: "ready"; lore: Lore | null };

function WikiSummary({ defindex }: { defindex: number }) {
  const [state, setState] = useState<LoreState>({ kind: "loading" });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setState({ kind: "loading" });
    fetchLore(defindex)
      .then((lore) => active && setState({ kind: "ready", lore }))
      .catch(() => active && setState({ kind: "failed" }));
    return () => {
      active = false;
    };
  }, [defindex, retry]);

  if (state.kind === "loading") return <p className="status">Asking the TF2 Wiki…</p>;
  if (state.kind === "failed") {
    return (
      <p className="status error" role="alert">
        Couldn't load the wiki's summary.{" "}
        <button type="button" onClick={() => setRetry((n) => n + 1)}>
          Retry
        </button>
      </p>
    );
  }
  if (!state.lore) return <p className="status">The wiki has no summary for this item.</p>;
  const { title, summary } = state.lore;
  return (
    <>
      <p>{summary}</p>
      <p className="item-credit">
        {title && (
          <>
            <a href={wikiUrl(title)} target="_blank" rel="noopener noreferrer">
              Read more on the Official TF2 Wiki
            </a>
            {" · "}
          </>
        )}
        Text licensed{" "}
        <a
          href="https://creativecommons.org/licenses/by-nc-sa/3.0/"
          target="_blank"
          rel="noopener noreferrer"
        >
          CC BY-NC-SA 3.0
        </a>
      </p>
    </>
  );
}

function PriceFact({ item }: { item: Cosmetic }) {
  const { price } = item;
  const [now] = useState(() => Date.now());
  const changed = price?.last_update != null ? new Date(price.last_update * 1000) : null;
  return (
    <>
      <span className={price ? "price" : "price none"}>
        {price ? formatPrice(price) : "unpriced"}
      </span>
      {price?.last_update != null && changed && (
        <span>
          changed{" "}
          <time dateTime={changed.toISOString()} title={changed.toLocaleDateString()}>
            {priceAge(price.last_update, now)}
          </time>
        </span>
      )}
      <a
        className="bptf"
        href={backpackUrl(item.name)}
        target="_blank"
        rel="noopener noreferrer"
        title={`${item.name} on backpack.tf`}
      >
        bp.tf ↗
      </a>
    </>
  );
}

export type OthersStatus = "loading" | "ready" | "failed";

function WearWith({
  item,
  cls,
  others,
  othersStatus,
  matrix,
  onOpen,
  onRetry,
}: {
  item: Cosmetic;
  cls: string;
  others: Cosmetic[];
  othersStatus: OthersStatus;
  matrix: ConflictMatrix | null;
  onOpen: (item: Cosmetic) => void;
  onRetry: () => void;
}) {
  const [text, setText] = useState("");
  const [showAll, setShowAll] = useState(false);
  const inputId = useId();

  const ready = othersStatus === "ready" && matrix !== null;
  const rows = ready ? pairings(item, others, matrix, text) : [];
  const total = ready ? pairings(item, others, matrix, "").length : 0;
  const shown = showAll ? rows : rows.slice(0, PAIRS_SHOWN);

  return (
    <section>
      <h3>Can I wear it with…</h3>
      {matrix && <p>{conflictSentence(item.equip_regions, matrix)}</p>}
      {othersStatus === "failed" ? (
        <p className="status error" role="alert">
          Can't reach the bench, so its clashes are unknown.{" "}
          <button type="button" onClick={onRetry}>
            Retry
          </button>
        </p>
      ) : !ready ? (
        <p className="status">Checking it against the {cls}'s cosmetics…</p>
      ) : (
        <>
          <label className="filter-label" htmlFor={inputId}>
            Name another {cls} cosmetic
          </label>
          <div className="toolbar">
            <input
              id={inputId}
              className="search"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setShowAll(false);
              }}
            />
          </div>
          {total > 0 && (
            <p>
              <strong>{total}</strong> {cls} cosmetic{total === 1 ? "" : "s"} clash
              {total === 1 ? "es" : ""} with it.
            </p>
          )}
          {rows.length === 0 ? (
            <p className="status" role="status">
              {emptyPairsNote(text, cls, item.name)}
            </p>
          ) : (
            <ul className="pair-list">
              {shown.map(({ item: other, regions }) => (
                <li key={other.defindex} className={regions.length > 0 ? "slot clash" : "slot"}>
                  {other.image_url && <img src={other.image_url} alt="" loading="lazy" />}
                  <span className="slot-name">
                    <AppLink href={itemPath(other)} onFollow={() => onOpen(other)}>
                      {other.name}
                    </AppLink>
                    <small>
                      {regions.length > 0 ? `clashes: ${regions.join(", ")}` : "fine together"}
                    </small>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {shown.length < rows.length && (
            <p className="status">
              <button type="button" onClick={() => setShowAll(true)}>
                Show all {rows.length}
              </button>
            </p>
          )}
        </>
      )}
    </section>
  );
}

/** One item in place of the grid. `App` keys it on the defindex, so its search box and
 * wiki read start fresh for each item. */
export default function ItemPage({
  load,
  cls,
  loadout,
  others,
  othersStatus,
  matrix,
  equipped,
  onEquip,
  onOpen,
  onClass,
  onBench,
  onRetryItem,
  onRetryBench,
}: {
  load: ItemLoad;
  cls: string;
  loadout: Cosmetic[];
  /** Everything `cls` can wear, once `othersStatus` is ready. */
  others: Cosmetic[];
  othersStatus: OthersStatus;
  /** Null until it has loaded: without it a hat would seem to fit under a full mask. */
  matrix: ConflictMatrix | null;
  equipped: boolean;
  onEquip: (item: Cosmetic) => void;
  onOpen: (item: Cosmetic) => void;
  onClass: (cls: string) => void;
  onBench: () => void;
  onRetryItem: () => void;
  onRetryBench: () => void;
}) {
  const item = load.kind === "missing" ? null : load.item;
  const heading = useRef<HTMLHeadingElement>(null);
  // An item already known at mount was opened from the bench, which is scrolled to its
  // card. One opened by URL isn't known yet, and must not steal focus on page load.
  const [openedInApp] = useState(item !== null);
  useEffect(() => {
    if (!openedInApp) return;
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [openedInApp]);

  const back = (
    <p className="item-back">
      <AppLink href={benchPath(cls, "")} onFollow={onBench}>
        ← All {cls} cosmetics
      </AppLink>
    </p>
  );

  if (!item) {
    return (
      <div className="item-page">
        {back}
        {load.kind === "missing" ? (
          <p className="status">That item isn't in the catalog.</p>
        ) : load.kind === "failed" ? (
          <p className="status error" role="alert">
            Couldn't open that item.{" "}
            <button type="button" onClick={onRetryItem}>
              Retry
            </button>
          </p>
        ) : (
          <p className="status">Loading the item…</p>
        )}
      </div>
    );
  }

  const tray = loadout.filter((c) => c.defindex !== item.defindex);
  const clashes = matrix ? trayClashes(item, tray, matrix) : [];

  return (
    <article className="item-page">
      {back}
      <div className="item-head">
        {item.image_url && <img src={item.image_url} alt="" />}
        <div>
          <h2 ref={heading} tabIndex={-1}>
            {item.name}
          </h2>
          <div className="regions">
            {item.equip_regions.map((r) => (
              <span key={r} className="region">
                {r}
              </span>
            ))}
          </div>
          <button type="button" className="save-btn" onClick={() => onEquip(item)}>
            {equipped ? "Remove from loadout" : "Add to loadout"}
          </button>
          {matrix && tray.length > 0 && (
            <p className={clashes.length > 0 ? "item-verdict clash" : "item-verdict"} role="status">
              {clashes.length > 0
                ? `Clashes with ${clashes
                    .map((c) => `${c.item.name} (${c.regions.join(", ")})`)
                    .join(", ")}.`
                : "Fits your current loadout."}
            </p>
          )}
        </div>
      </div>

      <dl className="item-facts">
        {item.used_by_classes.length > 0 && (
          <>
            <dt>Worn by</dt>
            <dd>
              {CLASSES.filter((c) => item.used_by_classes.includes(c)).map((c) => (
                <button
                  key={c}
                  type="button"
                  className="filter-chip"
                  aria-pressed={c === cls}
                  onClick={() => onClass(c)}
                >
                  {c}
                </button>
              ))}
            </dd>
          </>
        )}
        <dt>Price</dt>
        <dd>
          <PriceFact item={item} />
        </dd>
        {item.styles.length > 0 && (
          <>
            <dt>Styles</dt>
            <dd>{item.styles.join(", ")}</dd>
          </>
        )}
        {item.paintable && (
          <>
            <dt>Paintable</dt>
            <dd>Yes</dd>
          </>
        )}
        {item.holiday_restriction && (
          <>
            <dt>Holiday only</dt>
            <dd>{item.holiday_restriction.replace(/_/g, " ")}</dd>
          </>
        )}
      </dl>

      {load.kind === "ready" && load.item.description && (
        <blockquote className="item-quote">{load.item.description}</blockquote>
      )}
      {load.kind === "failed" && (
        <p className="status error" role="alert">
          Couldn't load this item's description.{" "}
          <button type="button" onClick={onRetryItem}>
            Retry
          </button>
        </p>
      )}

      <WearWith
        item={item}
        cls={cls}
        others={others}
        othersStatus={othersStatus}
        matrix={matrix}
        onOpen={onOpen}
        onRetry={onRetryBench}
      />

      <section>
        <h3>From the TF2 Wiki</h3>
        <WikiSummary defindex={item.defindex} />
      </section>
    </article>
  );
}
