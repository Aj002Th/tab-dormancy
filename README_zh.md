[English](README.md) | 简体中文

# Tab Dormancy

> 在系统空闲或锁屏后，按你定义的规则关闭不重要的标签页；关闭的标签会进入可搜索、可恢复的历史。

Tab Dormancy 是一个 Chrome / Edge 扩展：在系统空闲或锁屏后，用 `AND / OR / NOT` 规则关闭你不再需要的标签页。清理前可以预览命中数量，清理后可以在本地历史中搜索和恢复。它关闭的是标签页本身，而不是把页面留在原标签页上丢弃。

已在 [Chrome Web Store](https://chromewebstore.google.com/detail/tab-dormancy/eoaihnfmfakpiibfgkelgmcepeledeck) 和 [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/tab-dormancy/anpagbjjackofejhnlalolhickeklnba) 上架，同时也通过 [GitHub Releases](https://github.com/Aj002Th/tab-dormancy/releases) 分发。

## 截图

| 标签页 | 策略编辑 | 关闭历史 |
| --- | --- | --- |
| ![标签页](docs/screenshots/zh/tabs.png) | ![策略编辑](docs/screenshots/zh/strategies.png) | ![关闭历史](docs/screenshots/zh/history.png) |

## 主要特性

- **空闲与锁屏触发**：只在系统空闲或锁屏后清理，不会在工作时按固定时间打扰你。
- **可解释的规则**：用 `AND / OR / NOT` 组合真实标签页状态，内置温和、标准、激进三套预设。
- **清理前先预览**：查看命中数量和具体命中的标签页；自定义策略必须先预览成功才能启用。
- **快速清理**：最多把 4 条常用策略固定为弹窗按钮，并带二次确认。
- **默认保护重要标签**：排除固定、正在发声、当前激活和分组标签，每个窗口至少保留一个标签，并支持自定义保护名单。
- **可搜索的历史与恢复**：搜索关闭的标签页、撤销上一次清理，或按原窗口和标签组批量恢复。
- **本地优先的隐私保护**：不发起网络请求，不含遥测、分析、内容脚本、host permissions，也不读取浏览器历史记录 API。配置同步默认开启，可在设置中关闭，只使用浏览器账号自带的同步机制。
- **浏览器账号同步（默认开启）**：在同一 Chrome 或 Edge 账号登录的设备间同步设置和自定义策略；关闭历史、标签页和清理记录不会离开本机。
- **备份与迁移**：将设置和自定义策略导出为 JSON，并在其他浏览器或配置文件中导入。

## 安装

- **Chrome Web Store**：https://chromewebstore.google.com/detail/tab-dormancy/eoaihnfmfakpiibfgkelgmcepeledeck
- **Microsoft Edge Add-ons**：https://microsoftedge.microsoft.com/addons/detail/tab-dormancy/anpagbjjackofejhnlalolhickeklnba

从 [GitHub Releases](https://github.com/Aj002Th/tab-dormancy/releases) 安装开发版：下载 `tab-dormancy-vX.Y.Z.zip`，解压到固定目录，打开 `chrome://extensions`（Edge 使用 `edge://extensions`），开启开发者模式并选择**加载已解压的扩展程序**。开发者模式安装不会自动更新。

支持 Chrome 121+ 和基于 Chromium 的最新版 Edge，不支持 Firefox 和 Safari。

## 隐私与权限

关闭历史保存在本地扩展存储中。云同步默认开启：设置和自定义策略会写入浏览器账号自带的同步存储（`chrome.storage.sync`）并由 Chrome 或 Edge 负责同步；可以随时在设置中关闭云同步。关闭历史、标签页和清理记录不会同步，扩展自身也不发起网络请求。扩展不申请 host permissions，不注入内容脚本，不读取浏览器历史记录 API。使用的权限为 `tabs`、`storage`、`idle`、`alarms`、`tabGroups` 和 `sessions`；详见[隐私政策](https://aj002th.github.io/tab-dormancy/privacy/)。

## 文档

- [使用指南与规则参考](docs/guide.zh.md)
- [开发、架构与打包](CONTRIBUTING_zh.md)
- [隐私政策](https://aj002th.github.io/tab-dormancy/privacy/)
- [Releases](https://github.com/Aj002Th/tab-dormancy/releases) · [Issues](https://github.com/Aj002Th/tab-dormancy/issues)

## 开发

```bash
npm ci
npm run dev
npm run verify
```

架构、测试命令和打包流程见 [CONTRIBUTING_zh.md](CONTRIBUTING_zh.md)。

## 当前限制

- 只支持 Chrome / Edge 等 Chromium 浏览器（Chrome 121+），不支持 Firefox / Safari。
- 关闭的是标签页，不是休眠；恢复主要依赖 URL，完整页面状态不保证。
- 云同步使用浏览器账号同步，只在登录同一 Chrome 或 Edge 账号的设备间生效，Chrome 与 Edge 之间不互通；同步内容受浏览器同步空间限制（总计约 100 KB、单项 8 KB），冲突按最后修改自动处理。
- 不处理无痕窗口。
- 关闭历史默认保留 30 天、最多 5,000 条，均可在设置中调整。

## 许可证

[MIT](LICENSE) © 2026 Aj002Th
