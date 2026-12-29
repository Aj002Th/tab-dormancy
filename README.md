English | [简体中文](README_zh.md)

# Tab Dormancy

> After your system goes idle or locks, close unimportant tabs according to rules you define; closed tabs go into a searchable, restorable history.

Tab Dormancy is a Chrome / Edge extension that closes tabs you no longer need after your system is idle or locked, using rules you define with `AND / OR / NOT`. Preview matches before closing, then search or restore closed tabs from local history. It closes tabs rather than discarding them in place.

Available on the [Chrome Web Store](https://chromewebstore.google.com/detail/tab-dormancy/eoaihnfmfakpiibfgkelgmcepeledeck) and [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/tab-dormancy/anpagbjjackofejhnlalolhickeklnba), and also distributed through [GitHub Releases](https://github.com/Aj002Th/tab-dormancy/releases).

## Screenshots

| Tabs | Strategy editor | Closed history |
| --- | --- | --- |
| ![Tabs page](docs/screenshots/en/tabs.png) | ![Strategy editor](docs/screenshots/en/strategies.png) | ![Closed history](docs/screenshots/en/history.png) |

## Highlights

- **Idle and lock-screen triggers** — clean up only after your device is idle or locked; no timed interruptions while you work.
- **Explainable rules** — combine real tab facts with `AND / OR / NOT`, with gentle, standard, and aggressive presets.
- **Preview before closing** — see the match count and affected tabs first; custom strategies must be previewed before they can be enabled.
- **Quick cleanup** — keep up to 4 favorite strategies as popup buttons with a two-step confirmation.
- **Safe by default** — protects pinned, audible, active, and grouped tabs, keeps at least one tab per window, and supports a custom protection list.
- **Searchable history and restore** — search closed tabs, undo the last cleanup, or restore by original window and tab group.
- **Local-first privacy** — no network requests, telemetry, analytics, content scripts, host permissions, or history API. Configuration sync is on by default, can be turned off in Settings, and uses only your browser account's built-in sync.
- **Browser account sync, on by default** — sync settings and custom strategies across devices signed into the same Chrome or Edge account. Closed history and cleanup records never leave the device.
- **Backup and migration** — export and import settings and custom strategies as JSON.

## Install

- **Chrome Web Store**: https://chromewebstore.google.com/detail/tab-dormancy/eoaihnfmfakpiibfgkelgmcepeledeck
- **Microsoft Edge Add-ons**: https://microsoftedge.microsoft.com/addons/detail/tab-dormancy/anpagbjjackofejhnlalolhickeklnba

To install a development build from [GitHub Releases](https://github.com/Aj002Th/tab-dormancy/releases), download `tab-dormancy-vX.Y.Z.zip`, extract it, open `chrome://extensions` (or `edge://extensions`), enable Developer mode, and choose **Load unpacked**. Developer-mode installs do not update automatically.

Supports Chrome 121+ and the latest Chromium-based Edge. Firefox and Safari are not supported.

## Privacy and permissions

Closed-tab history stays in local extension storage. Cloud sync is on by default: settings and custom strategies are copied to your browser account's built-in sync storage (`chrome.storage.sync`) and synchronized by Chrome or Edge. You can turn cloud sync off at any time in Settings; closed history, tabs, and cleanup records are never synced, and the extension makes no network requests of its own. The extension does not request host permissions, inject content scripts, or read the browser history API. It uses `tabs`, `storage`, `idle`, `alarms`, `tabGroups`, and `sessions`. See the [privacy policy](https://aj002th.github.io/tab-dormancy/privacy/) for details.

## Documentation

- [User guide and rule reference](docs/guide.md)
- [Development, architecture, and packaging](CONTRIBUTING.md)
- [Privacy policy](https://aj002th.github.io/tab-dormancy/privacy/)
- [Releases](https://github.com/Aj002Th/tab-dormancy/releases) · [Issues](https://github.com/Aj002Th/tab-dormancy/issues)

## Development

```bash
npm ci
npm run dev
npm run verify
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the architecture, test commands, and packaging.

## Limitations

- Chromium browsers only (Chrome 121+ / Edge); Firefox and Safari are not supported.
- Closes tabs rather than discarding them; restore relies mainly on URLs and full page state is not guaranteed.
- Cloud sync uses browser account sync and works only between devices signed into the same Chrome or Edge account; Chrome and Edge do not sync with each other. Synced configuration is subject to the browser's sync storage quota (about 100 KB total, 8 KB per item), and conflicts are resolved automatically in favor of the later edit.
- Does not handle incognito windows.
- Closed history is retained for 30 days and up to 5,000 entries by default; both can be adjusted in settings.

## License

[MIT](LICENSE) © 2026 Aj002Th
