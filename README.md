# TF2 Loadout Assistant

Try on Team Fortress 2 cosmetics before you trade for them: see what clashes and what the
whole loadout costs.

**Try it: https://tf2.yusufaf.dev**

![A Spy loadout on the bench: five cosmetics in the tray, an INCOMPATIBLE stamp on the two hats, and the estimated value of the whole loadout](docs/screenshot.png)

A bench for Team Fortress 2 cosmetic loadouts: browse a class's cosmetics, try them on,
and get equip-conflict detection and backpack.tf price estimates. An optional LLM
advisor suggests loadouts from a described style ("look like a cop").

- **Backend:** Python / FastAPI — a TF2 cosmetic catalog (Valve item schema), an
  equip-region conflict engine, backpack.tf pricing, and item lore reused from
  [`tf2-wiki-mcp`](https://github.com/yusufaf/tf2-wiki-mcp).
- **Frontend:** React + Vite — a class browser and loadout tray with per-item cards
  (image, price, conflict badges), filters for class scope, sort order (including
  price), a refined-metal budget cap, paint, styles and Halloween restrictions, saved
  loadouts (in the browser, or on your Steam account once signed in) with share links,
  a page per item (what it can't be worn with, a "Can I wear it with…" check, price and
  when it last changed, styles, and the TF2 Wiki's summary),
  a Download image button for the tray (the same server-drawn PNG a shared link
  previews with),
  a budget-aware advisor chat panel, and a manual loadout.tf handoff link.

3D model rendering is intentionally **out of scope for v1**.

Frontend visual/styling conventions live in [`DESIGN.md`](./DESIGN.md).

## The advisor runs on your own API key

The chat advisor runs on [Pydantic AI](https://ai.pydantic.dev/), and the server holds
no LLM credential at all. The first time you open the advisor it asks for a provider
(Anthropic, OpenAI, or OpenRouter — one fixed model each) and an API key, and links to
the selected provider's key and pricing pages. The key is kept in your browser's
`localStorage`, or in `sessionStorage` for that tab only if you tick "Keep for this tab
only"; it travels with each message as a request header, the server builds a model for
that one turn, and nothing is stored or logged server-side. Clear it any time with
"Forget key" (signing out clears it too).

`/healthz` reports `"chat": true` whenever the service built; a turn without a key, or
with one the provider rejects, is a `401` and the panel reopens the key form.

Weaker models are the main quality risk here — they tend to recommend items they
never looked up. The API re-resolves every suggested defindex against the
catalog before returning it, so invented items are dropped rather than displayed.

## Running it

Needs [uv](https://docs.astral.sh/uv/), [Bun](https://bun.com) and Node 22+. Bun installs the frontend's packages; Node runs Vite and Vitest.

```sh
uv sync
cp .env.example .env     # then fill in the keys you have
uv run tf2-loadout-api   # http://127.0.0.1:8000

cd frontend && bun install && bun run dev   # http://localhost:5173
```

The API serves `/cosmetics`, `/cosmetics/{defindex}`, `/cosmetics/lookup`, `/equip-conflicts`,
`/lore/{defindex}`, `/loadout/conflicts`, `/chat`, `/chat/stream`, `/chat/providers`,
`/og/b/{payload}.png` (a loadout drawn as a 1200x630 PNG), and `/healthz`. Steam sign-in adds `/auth/steam/login`, `/auth/steam/return`, `/auth/me`,
`/auth/logout`, `/me/inventory`, `/me/loadouts`, and `/me/loadouts/{loadout_id}`; each
answers `503` while its service isn't configured. Chat is stateless — the client sends
the transcript back with each turn. `/healthz` also reports the app version, the deployed
commit (`git_sha`, from the `GIT_SHA` build arg) and each cached data file's age, and
`/cosmetics` carries `prices_as_of` with a `last_update` on each price.

The catalog and prices are served from `.cache/`, which `uv run tf2-loadout-refresh` builds
(with `STEAM_API_KEY` and `BACKPACK_TF_API_KEY` set). It validates the new data against the
previous cache and replaces every file or none, so a failed refresh leaves the old cache in
place; `--catalog-if-changed` keeps the catalog when Valve's items_game hasn't changed. If
the API exits with a `StaleCacheError`, the cache predates the current format: run the
refresh.

### Deploys

`.github/workflows/deploy.yml` refreshes the data and deploys at 00:23, 08:23 and 16:23 UTC,
and on demand with `gh workflow run deploy.yml`. Each run targets main's newest commit whose
CI passed. Its `refresh` job restores the previous `.cache/` from the Actions cache, runs
`tf2-loadout-refresh --catalog-if-changed` (retrying a failed fetch, exit 5, twice) and saves
the result; its `deploy` job restores exactly that cache, runs `fly deploy --remote-only` with
`GIT_SHA`, and checks that `/healthz` serves that commit with prices under an hour old. They
are separate jobs so the Fly token and the API keys never share a runner.

One-time setup: create a `production` environment whose deployment branches are limited to
`main` and no required reviewers or wait timer (both jobs use it, and a scheduled run has
nobody to approve it), and put `STEAM_API_KEY`, `BACKPACK_TF_API_KEY` and `FLY_API_TOKEN` on
it rather than as repository secrets (a repository secret is readable from any branch's
workflow, and the workflow can't tell the difference). `FLY_API_TOKEN` is an app-scoped deploy token from
`fly tokens create deploy -a tf2-loadout-af`, not a personal `fly auth token`.

- Exit 3 (validation failed) needs a human: once the swing is confirmed real, dispatch with
  `-f force=true`. `-f deploy=false` refreshes and saves the cache without deploying.
- A failed deploy: "Re-run all jobs" or dispatch a new run. Re-running only the `deploy` job
  works within 30 minutes of its refresh; after that it refuses, since it would ship that
  run's older commit and prices.
- By hand from a clean clone: `uv run tf2-loadout-refresh`, then
  `fly deploy --build-arg GIT_SHA=$(git rev-parse HEAD)`. A laptop's `.cache/` can be older
  than production's, so always refresh first.
- A merge doesn't deploy itself: it ships at the next scheduled run, up to 8 hours later.
  Dispatch a run to ship it sooner.
- The refresh gates every deploy, so while Steam or backpack.tf is down (exit 5) or a
  validation failure (exit 3) is unresolved, no code ships either. For an urgent code fix
  during an outage, deploy by hand from a checkout whose `.cache/` is at least as new as
  production's (compare `/healthz`'s `data` ages).
- Only one run can wait behind the one in progress: a newer one replaces it. A dispatch
  (say `force=true`) queued behind a running deploy can be dropped for the next scheduled
  run, so dispatch once nothing is running.
- GitHub turns off scheduled workflows after 60 days without repository activity, with no
  alert. Renovate's merges normally keep the repo active; if prices go stale, check that the
  workflow is still enabled under Actions.

## Tests

```sh
uv run pytest            # unit tests; never reaches a model or an external API
uv run pytest --live     # also runs the tests that hit real APIs (never writes .cache)

cd frontend && bun run test # Vitest over the frontend's logic modules (no DOM or component tests)
```

CI (`.github/workflows/ci.yml`) runs the default pytest suite plus the frontend's Vitest, oxlint and typecheck/build on every pull request and push to main; the `--live` tests never run there.

Agent tests drive Pydantic AI's `TestModel` / `FunctionModel`, and a session fixture
pins `ALLOW_MODEL_REQUESTS` to `False`, so no test can reach a provider by accident.

## Credits & licensing

- **Code** is MIT licensed (see [`LICENSE`](./LICENSE)). That covers the code only; the
  assets below keep their own terms.
- **Class icons** (`frontend/public/classes/`) are from the
  [Official TF2 Wiki](https://wiki.teamfortress.com/), licensed
  [CC BY-NC-SA 3.0](https://creativecommons.org/licenses/by-nc-sa/3.0/). Note the
  **non-commercial** clause — keep this project non-commercial or replace these assets.
- **Pricing data** is from [backpack.tf](https://backpack.tf/).
- **Item images and the cosmetic schema** are property of Valve Corporation. Team
  Fortress 2 is a trademark of Valve. This is an unofficial fan project, not affiliated
  with or endorsed by Valve.
- **"Sign in through Steam" button** (`frontend/public/steam/sits_01.png`) is Valve's
  official image from [steamcommunity.com/dev](https://steamcommunity.com/dev), used as
  Valve requests for Steam OpenID sign-in.

Attribution is also surfaced in the site footer, to satisfy the CC BY-NC-SA terms and the
Steam Web API Terms' link requirement.
