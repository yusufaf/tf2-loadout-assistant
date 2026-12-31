import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { Cosmetic, EquipRegion, EquipRegions } from "./api";
import AppLink from "./AppLink";
import { CLASSES } from "./classes";
import { PAIRS_SHOWN } from "./itemDetail";
import type { OthersStatus } from "./ItemPage";
import { regionItems, regionNote } from "./regions";
import { REGIONS_PATH, benchPath, itemPath, regionLabel, regionPath } from "./routes";

interface FrameProps {
  cls: string;
  /** Opened from a link here: the page takes scroll and focus. One opened by URL or Back
   * must not. */
  inApp: boolean;
  onBench: () => void;
}

/** What both pages share. The heading doesn't wait for the regions, so an in-app open has
 * something to focus before they have loaded. */
function Frame({
  cls,
  inApp,
  onBench,
  crumb,
  title,
  headingRef,
  children,
}: FrameProps & {
  crumb?: ReactNode;
  /** Null for a region that doesn't exist. */
  title: string | null;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  children: ReactNode;
}) {
  const ownRef = useRef<HTMLHeadingElement>(null);
  const heading = headingRef ?? ownRef;
  const [openedInApp] = useState(inApp);
  useEffect(() => {
    if (!openedInApp) return;
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [openedInApp, heading]);
  return (
    <article className="item-page">
      <p className="item-back">
        <AppLink href={benchPath(cls, "")} onFollow={onBench}>
          ← All {cls} cosmetics
        </AppLink>
        {crumb}
      </p>
      {title !== null && (
        <h2 ref={heading} tabIndex={-1}>
          {title}
        </h2>
      )}
      {children}
    </article>
  );
}

/** Shown until the regions are here. */
function Pending({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  if (!failed) return <p className="status">Loading the equip regions…</p>;
  return (
    <p className="status error" role="alert">
      Couldn't load the equip regions.{" "}
      <button type="button" onClick={onRetry}>
        Retry
      </button>
    </p>
  );
}

interface RegionsProps extends FrameProps {
  regions: EquipRegions | null;
  failed: boolean;
  onRegion: (slug: string) => void;
  onRetry: () => void;
}

export function RegionIndex({
  regions,
  failed,
  onRegion,
  onRetry,
  ...frame
}: RegionsProps & {
  /** The app's, so the footer link can refocus the heading of a page already open. */
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  return (
    <Frame {...frame} title="TF2 equip regions">
      {!regions ? (
        <Pending failed={failed} onRetry={onRetry} />
      ) : (
        <>
          <p>{regions.summary}</p>
          <ul className="pair-list">
            {regions.regions.map((r) => (
              <li key={r.slug} className="slot">
                <span className="slot-name">
                  <AppLink href={regionPath(r.slug)} onFollow={() => onRegion(r.slug)}>
                    {r.label}
                  </AppLink>
                  <small>{regionNote(r)}</small>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Frame>
  );
}

function RegionList({
  region,
  cls,
  cosmetics,
  listStatus,
  onOpen,
  onRetry,
}: {
  region: EquipRegion;
  cls: string;
  cosmetics: Cosmetic[];
  listStatus: OthersStatus;
  onOpen: (item: Cosmetic) => void;
  onRetry: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  if (listStatus === "failed") {
    return (
      <p className="status error" role="alert">
        Can't reach the bench, so its cosmetics can't be listed.{" "}
        <button type="button" onClick={onRetry}>
          Retry
        </button>
      </p>
    );
  }
  // A class that can wear nothing here is about to be switched by `App`.
  if (listStatus === "loading" || !region.classes[cls]) {
    return <p className="status">Loading the cosmetics that use it…</p>;
  }
  const items = regionItems(cosmetics, region.slug);
  const shown = showAll ? items : items.slice(0, PAIRS_SHOWN);
  return (
    <>
      <ul className="pair-list">
        {shown.map((c) => (
          <li key={c.defindex} className="slot">
            {c.image_url && <img src={c.image_url} alt="" loading="lazy" />}
            <span className="slot-name">
              <AppLink href={itemPath(c)} onFollow={() => onOpen(c)}>
                {c.name}
              </AppLink>
            </span>
          </li>
        ))}
      </ul>
      {shown.length < items.length && (
        <p className="status">
          <button type="button" onClick={() => setShowAll(true)}>
            Show all {items.length}
          </button>
        </p>
      )}
    </>
  );
}

/** One region in place of the grid. `App` keys it on the slug. */
export function RegionPage({
  slug,
  regions,
  failed,
  cosmetics,
  listStatus,
  onRegion,
  onRegions,
  onOpen,
  onClass,
  onRetry,
  ...frame
}: RegionsProps & {
  slug: string;
  /** Everything `cls` can wear, once `listStatus` is ready. */
  cosmetics: Cosmetic[];
  listStatus: OthersStatus;
  onRegions: () => void;
  onOpen: (item: Cosmetic) => void;
  onClass: (cls: string) => void;
}) {
  const { cls } = frame;
  const region = regions?.regions.find((r) => r.slug === slug);
  const crumb = (
    <>
      {" · "}
      <AppLink href={REGIONS_PATH} onFollow={onRegions}>
        All equip regions
      </AppLink>
    </>
  );
  const title = regions && !region ? null : `${regionLabel(slug)} equip region`;
  return (
    <Frame {...frame} crumb={crumb} title={title}>
      {!regions ? (
        <Pending failed={failed} onRetry={onRetry} />
      ) : !region ? (
        <p className="status">That equip region isn't in the catalog.</p>
      ) : (
        <>
          <p>{region.summary}</p>
          <dl className="item-facts">
            {region.blocks.length > 0 && (
              <>
                <dt>Also blocks</dt>
                <dd>
                  {region.blocks.map((b) => (
                    <AppLink
                      key={b}
                      className="region"
                      href={regionPath(b)}
                      onFollow={() => onRegion(b)}
                    >
                      {regionLabel(b)}
                    </AppLink>
                  ))}
                </dd>
              </>
            )}
            <dt>Worn by</dt>
            <dd>
              {CLASSES.filter((c) => region.classes[c]).map((c) => (
                <button
                  key={c}
                  type="button"
                  className="filter-chip"
                  aria-pressed={c === cls}
                  onClick={() => onClass(c)}
                >
                  {c} ({region.classes[c]})
                </button>
              ))}
            </dd>
          </dl>
          <section>
            <h3>{cls} cosmetics that use it</h3>
            <RegionList
              key={cls}
              region={region}
              cls={cls}
              cosmetics={cosmetics}
              listStatus={listStatus}
              onOpen={onOpen}
              onRetry={onRetry}
            />
          </section>
        </>
      )}
    </Frame>
  );
}
