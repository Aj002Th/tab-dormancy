[简体中文](guide.zh.md)

# Tab Dormancy User Guide

Detailed usage and rule reference for Tab Dormancy.

## Features

### Automatic triggers, not scheduled interruptions

- **Idle trigger**: run a cleanup once the system has been idle for the configured threshold, 15 minutes by default.
- **Lock-screen trigger**: after the screen locks, wait another 15 minutes by default; unlocking during that time cancels this cleanup. You can disable the lock-screen trigger or set the delay to 0 to run immediately.
- **Manual trigger**: preview and clean up at any time from the popup or dashboard.
- **No cleanup on startup**: on browser startup it only validates state, evicts history, and reconciles unfinished cleanup; it does not close tabs as soon as the browser opens.

### Composable rule engine

Rules are not a fixed set of switches but an expression tree:

- Supports `AND` (all must match), `OR` (any must match), and `NOT` (negation).
- Groups can nest up to 8 levels, with at most 200 total nodes.
- A condition consists of "tab fact + operator + value".
- Text comparisons are case-insensitive.
- Domain matching respects hostname boundaries: `google.com` matches `mail.google.com` but not `evilgoogle.com`.
- Wildcards support `*` and `?`; regular expressions are not supported.

### Quick cleanup

Mark strategies as "quick cleanup" (4 by default, adjustable from 1 to 8 in settings) and they appear as Clean buttons in the popup. The first click only expands the row; the second one, on Confirm, actually runs it, while Cancel or Escape slides it back. A quick cleanup uses that one strategy only and leaves the everyday active strategy and automatic cleanup untouched. The active strategy does not need to be added — the main button at the top of the popup already uses it. It fits "I spent the day on one job with dozens of tabs open, and want them gone in one click".

### Three ready-to-use presets

| Preset | Match condition | Extra protection |
|---|---|---|
| Mild | Not visited for more than 7 days | Pinned, audible, active, in a tab group |
| Standard | Not visited for more than 3 days | Pinned, audible, active, in a tab group |
| Aggressive | Not visited for more than 1 day | Pinned, audible, active |

"Standard" is enabled by default. Presets are read-only; copy one to modify it freely.

### Preview, explain, then execute

- The popup shows how many tabs the current strategy is expected to clean up.
- The dashboard's "Tabs" page marks matches; expand a match to see the actual value of each condition's facts.
- Custom strategies preview the match count in real time while editing; a strategy that has not been successfully previewed cannot be enabled.
- If a strategy uses a fact the current browser does not support, automatic cleanup pauses and shows the reason instead of silently skipping.

### Safe cleanup

Beyond the rules themselves, the extension enforces a set of protections that cannot be bypassed:

- Handles every tab in normal, non-incognito windows: regular web pages, local files, new tab pages, browser-internal pages, extension pages, `about:`, `view-source:`, `data:`, `blob:` and more all enter rules and the tabs list. Incognito windows and non-normal windows such as popups, apps and DevTools windows are always skipped.
- The global protection list in Settings intercepts after a rule matches: a protected tab stays open and shows "Protected" with the matched pattern. The default list covers common system and extension pages (visible, editable and resettable in Settings; new tab pages are not protected by default).
- Keeps at least one tab per window, preferring the active tab, then the most recently accessed tab.
- Re-reads the tab before closing and confirms that `id`, `windowId`, and URL are unchanged; if anything changed, it skips the tab.
- Writes the close snapshot to history first; if the write fails, it cancels this cleanup and closes no tabs.
- Cleanup jobs are mutually exclusive, close at most 4 tabs at a time, and a failure on one tab does not affect the others.
- The result of the most recent cleanup can be undone from the popup.

### Searchable, restorable closed history

- Retains records for 30 days and up to 5,000 entries by default; both the retention days and the maximum entry count can be adjusted in settings.
- Search by title, URL, or domain, and filter by trigger (idle / locked / manual) and restore status.
- Supports single-select, multi-select, and bulk restore.
- Restore to the current window, or create new windows grouped by original window.
- Makes a best effort to restore tab groups, pinned state, and grouping attributes.
- When restoring to the current window, it first tries to restore more native state through Chrome's `sessions` API by default, falling back to opening the URL normally on failure; when rebuilding the original window, it prioritizes window and group placement.
- After a restore, records are not deleted but marked as "restored".

### Local-first

- The extension makes no network requests of its own, and has no telemetry, analytics, or remote configuration.
- No content scripts; does not inject into web pages.
- No `history` permission; does not read browsing history.
- Does not request host permissions.
- Settings, strategies, and history are stored in local `chrome.storage.local`, and temporary session IDs are stored in `chrome.storage.session`. Configuration sync is on by default and can be turned off in Settings; while on, it uses the browser's built-in `chrome.storage.sync`.

### Cloud sync

- Cloud sync is enabled by default on first start. You can turn it off with “Enable sync on this device” in **Settings → Cloud sync**; an explicit opt-out is remembered across restarts and does not erase data already in browser account sync. Sync only transfers data when browser sync is enabled for your Chrome or Edge account and the other device also has the extension installed and sync enabled. Chrome and Edge do not sync with each other.
- Synced content: all 11 settings fields, including cleanup thresholds, protection list, quick cleanup and history retention limits, theme and language; plus every custom strategy with its stable ID. Built-in presets, closed history, open tabs, cleanup progress and diagnostics are never synced.
- Sync is automatic after the first enable and uses no extension-operated server. Changes merge per setting field or per strategy; when the same field or strategy is changed on two devices, the later edit (using a logical clock) wins automatically without a conflict dialog. Deleted strategies leave a tombstone so stale devices do not bring them back; tombstones are cleaned after 90 days.
- Browser sync storage limits apply: about 100 KB total, 8 KB per item. Large records are compressed before storing. If the final configuration still cannot fit, sync pauses without writing partial data and shows the reason in Settings; local cleanup keeps working.
- If cloud data is corrupt or incomplete, sync pauses and Settings offers “Overwrite cloud with this device” after confirmation. If a device's local sync state is corrupt, sync pauses; enabling sync again rebuilds it without automatically overwriting cloud settings.
- Turning sync off stops syncing on this device but does not delete data already in browser account sync. Settings save only fields you actually changed, so viewing an outdated form cannot overwrite remote changes to untouched fields. When a background merge updates settings while the form is open, untouched fields refresh and unsaved drafts are preserved.
- For syncing across different browser vendors, accounts, or larger shared data, use export/import.

### Backup and migration

- Export settings and custom strategies as one JSON file, then import it in another browser or profile.
- Importing replaces the current custom strategies and settings; built-in presets are kept, and closed history is not included.
- Import and export are manual and stay local. Cloud sync (on by default) remains a separate automatic mechanism and does not include closed history.

## Usage

### Popup

Click the Tab Dormancy icon in the toolbar:

- View the currently enabled strategy and the expected cleanup count.
- After you click the cleanup button, a confirmation box expands in place; tabs close only after you confirm.
- When cleanup finishes, you can undo it or open the dashboard to continue.
- If something is abnormal, such as a strategy being unavailable or cleanup already in progress, the popup shows the reason directly.

### Dashboard

Click the gear button in the top right of the popup, or "Extension options" on the extension details page, to open the dashboard.

| Page | Purpose |
|---|---|
| Tabs | View the current strategy, manageable tabs, match status, fact values, and rule evaluation; filter by window when there are multiple windows, and start cleanup directly |
| Closed history | Search, filter, bulk restore, delete, or clear history |
| Strategies | View presets and custom strategies; click a card to view and edit rules, or enable, copy, or delete one |
| Settings | Adjust interface language, appearance theme, idle cleanup, lock-screen cleanup, protection list, and history retention in groups; browser-account cloud sync is on by default with visible status, retry and overwrite-cloud recovery; import or export settings and custom strategies; restore defaults or discard unsaved changes; a pinned bar at the bottom shows unsaved/saved status, leaving the page confirms unsaved changes, and a failed load can be retried directly |
| Diagnostics | View the Chrome version and capability support to determine which rules can run; warnings such as paused strategies appear at the top of every page |

### Editing strategies

1. On the "Strategies" page, click any strategy card to view and edit its rules; creating a strategy or copying a preset opens the editor directly and shows a live-updating "Draft" card at the bottom of the list. Clicking "Cancel creation" in the editor removes the draft card as well. Strategy cards summarize rules with the primary condition and an "Exclude" label; view the full conditions in the editor on the right, which aligns with the currently selected card and scrolls into view automatically.
2. Use the visual editor to add conditions or subgroups, switch `AND / OR`, and add "negate" to a condition or group. Boolean conditions express true/false directly through "negate"; there is no need to choose "yes / no".
3. Time-based numeric conditions accept minutes, hours, or days and are stored internally in minutes; changes preview the expected match count in real time, and hovering over the preview tooltip shows up to 5 matching examples. Strategy cards display time limits in days, hours, or minutes.
4. Save after a successful preview to enable the strategy; custom strategies that have not been previewed cannot be enabled. An enabled strategy's button shows "Active" and cannot be clicked again; when the currently enabled strategy has no content changes, the "Save" and "Save and enable" buttons are also disabled.
5. Built-in presets cannot be modified or deleted, only copied, and do not show a save button; an enabled strategy cannot be deleted, and at least one strategy must remain.

### Common rule examples

The examples below illustrate rule meaning; configure them with the visual editor when editing:

- **Protect work sites**: `NOT domain inDomainList ["github.com", "company.com"]`
- **Clean up only during a big sweep**: `totalTabCount > 30 AND lastActiveMinutes > 1440`
- **Clean up only outside the current window**: `windowFocused is false AND lastActiveMinutes > 1440`
- **Protect tab groups whose name contains "Work"**: `NOT (grouped AND groupTitle contains "Work")`
- **Clean only new tab pages**: `newTabPage is true`
- **Clean only local file pages**: `localFilePage is true`

> If a tab's "last accessed time" is unavailable, all numeric comparisons based on `lastActiveMinutes` are treated as no match to avoid accidental closes.

## Rule conditions

### Available facts

| Fact | Type | Meaning |
|---|---|---|
| `lastActiveMinutes` | Number | Minutes since the last access; treated as unknown and does not match when unavailable |
| `totalTabCount` | Number | Total number of manageable tabs across all normal windows |
| `windowTabCount` | Number | Number of manageable tabs in the same window |
| `pinned` | Boolean | Whether the tab is pinned |
| `audible` | Boolean | Whether the tab is playing sound |
| `active` | Boolean | Whether the tab is the active tab in its window |
| `muted` | Boolean | Whether the tab is muted |
| `discarded` | Boolean | Whether the tab has been discarded by the browser |
| `frozen` | Boolean | Whether the tab has been frozen by Chrome (requires Chrome 132+) |
| `grouped` | Boolean | Whether the tab belongs to a tab group |
| `groupCollapsed` | Boolean | Whether the tab's tab group is collapsed |
| `windowFocused` | Boolean | Whether the tab's window is focused |
| `onlyTabInWindow` | Boolean | Whether the tab is the only manageable tab in its window |
| `newTabPage` | Boolean | Whether this is the browser new tab page (`chrome://newtab`, `edge://newtab`, `chrome-search://local-ntp`…); excludes `about:blank` |
| `localFilePage` | Boolean | Whether this is a local `file:` page |
| `domain` | Text | Hostname, for example `mail.google.com` |
| `url` | Text | Full URL |
| `title` | Text | Page title |
| `groupTitle` | Text | Tab group name; an empty string when not grouped |

`lastActiveMinutes` relies on the browser's `lastAccessed` field; `frozen` requires Chrome 132+; `grouped`, `groupCollapsed`, and `groupTitle` rely on tab group capabilities. Facts that the current browser does not support are disabled in the editor.

"Manageable tabs" means every tab with a valid URL in normal, non-incognito windows, including regular web pages, local files, new tab pages, browser-internal pages, extension pages, `about:`, `view-source:`, `data:`, `blob:` and more. Incognito windows, non-normal windows (popups, apps, DevTools windows), and tabs without a URL yet are not counted and will not be closed. The protection list intercepts after rule matching; the default list is visible and editable in Settings and can be restored.

### Operators

| Type | Operators |
|---|---|
| Number | `gt`, `gte`, `lt`, `lte`, `eq`, `neq` |
| Boolean | `is` |
| Text | `equals`, `contains`, `startsWith`, `endsWith` |
| Domain | In addition to text operators, supports `matchesDomain`, `inDomainList` |
| Wildcard | `matchesGlob`, supports `*` and `?` |
| Logic | `all` (AND), `any` (OR), `not` (NOT) |

### Expression limits

- Each `AND` / `OR` group has at least 1 child node and at most 20 direct children.
- `NOT` must have exactly 1 child node.
- Expression depth does not exceed 8, and total nodes do not exceed 200.
- Empty groups cannot be saved because an empty `AND` matches every tab.
- Numbers must be finite; minute values range from 0 to 525,600.
- Text length does not exceed 512; domain lists take one entry per line, up to 50 entries.
- Operators must match the fact type; facts that the current browser does not support cannot be saved or enabled.
