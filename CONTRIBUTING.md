[简体中文](CONTRIBUTING_zh.md)

# Contributing to Tab Dormancy

Issues and pull requests are welcome. Please open an issue before making large changes.

## Architecture

The project is layered into "pure logic, browser adapter, background orchestration, and UI"; core logic does not depend directly on Chrome APIs, which makes it easier to test and explain.

```text
src/
  core/       Pure functions: fact building, rule evaluation, cleanup planning, history and restore planning
  platform/   Chrome API adapters: tabs/windows/idle/alarms/tabGroups/sessions/storage
  background/ service worker: event listeners, message routing, composition root
  ui/         popup and dashboard, reading and writing only through typed messages
  shared/     Cross-layer types, constants, errors, and URL utilities
```

Runtime data flow:

```text
chrome.idle / alarm / user actions
              │
              ▼
   background service worker
              │
              ▼
   core: rule evaluation → cleanup plan → history snapshot
              │
              ▼
   chrome.tabs / chrome.storage
              ▲
              │
   popup / dashboard (typed messages)
```

Key design decisions:

- **`core` does not import `chrome.*`**: inputs are tab snapshots, window/group snapshots, strategies, and the current time; outputs are facts, match results, cleanup plans, and restore plans.
- **`background` is the only composition root**: it listens for idle, lock, alarm, and UI messages, reads state, calls core, and writes back to storage.
- **The UI does not close tabs directly**: all write operations such as cleanup, restore, strategies, and settings go through typed messages to the service worker.
- **Capability detection and degradation**: detects at runtime whether `lastAccessed`, `frozen`, `tabGroups`, and `sessions` are available; unsupported facts are disabled in the editor, and strategies containing them pause automatic cleanup.
- **Sharded history storage**: `history:index` stores summaries and `history:item:<id>` stores full records, avoiding rewriting all history on every update.
- **Temporary session ID**: the browser session ID is stored in `chrome.storage.session` to correctly distinguish original windows during restore, avoiding incorrect merging when `windowId` is reused after a browser restart.
- **Optional configuration sync**: `src/core/sync` holds pure logic (HLC clocks, record codec, per-field/per-strategy LWW merge); `src/background/config-sync.ts` handles local change detection, remote validation, quota preflight, debounce/retry, and writing merged config back locally. Remote data uses only `tds:` keys in `chrome.storage.sync`; sync metadata lives locally under `sync:state`, and closed history never enters that namespace.

## Development

```bash
npm ci
npm run icons
npm run dev
```

`npm run dev` continuously watches source files and rebuilds `dist/`, but the browser does not reload the extension automatically. After each build, click "Reload" for Tab Dormancy in `chrome://extensions`; if the dashboard is already open, refresh the page as well.

Common commands:

| Command | Description |
|---|---|
| `npm run dev` | Vite watch build |
| `npm run build` | One-off build with artifact and size-budget checks |
| `npm run typecheck` | TypeScript check |
| `npm run lint` | Biome check |
| `npm test` | Unit and integration tests |
| `npm run test:e2e` | Build, then run Playwright E2E |
| `npm run verify` | typecheck + lint + test + build |
| `npm run package` | Build and produce a release ZIP |
| `npm run package:zip` | Package the existing `dist/` only |

E2E requires installing a browser first:

```bash
npx playwright install chromium
npm run test:e2e
```

`npm run test:e2e` uses headed Chromium; on Linux CI it must be run through `xvfb-run`.

## Packaging

```bash
npm run package
```

Output:

```text
release/
  tab-dormancy-vX.Y.Z.zip
  SHA256SUMS
```

The ZIP contains the contents of `dist/`, with `manifest.json` at the archive root. Packaging verifies:

- `package.json` and `dist/manifest.json` have the same version;
- when `--tag` is passed, the tag matches the version;
- the build artifacts are complete and pass the JS/CSS size gates.

## Release workflows

Pushing a `v*` tag runs the `Release` workflow: build and tests, upload GitHub Release assets, then publish to Edge and Chrome in parallel. Each publishing target is its own job, so a failed store can be retried without touching the others.

The `Release` workflow can also be dispatched manually with an existing tag and a `target`:

- `all`: GitHub Release + Edge + Chrome
- `stores`: Edge + Chrome only
- `chrome`: Chrome Web Store only
- `edge`: Microsoft Edge Add-ons only
- `github-release`: GitHub Release assets only

The `prepare` job always re-runs verification, E2E tests and packaging from that tag, then passes the ZIP and `SHA256SUMS` to the publishing jobs as an artifact, avoiding duplicate packaging or resubmitting stores that already succeeded.
