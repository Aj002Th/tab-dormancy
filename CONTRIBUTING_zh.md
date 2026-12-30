[English](CONTRIBUTING.md)

# 为 Tab Dormancy 做贡献

欢迎提交 issue 和 pull request。较大的改动请先开 issue 讨论。

## 架构

项目按“纯逻辑、浏览器适配、后台编排、界面”分层，核心逻辑不直接依赖 Chrome API，方便测试和解释。

```text
src/
  core/       纯函数：事实构建、规则求值、清理计划、历史与恢复计划
  platform/   Chrome API 适配：tabs/windows/idle/alarms/tabGroups/sessions/storage
  background/ service worker：事件监听、消息路由、组合根
  ui/         popup 与 dashboard，只通过类型化消息读写
  shared/     跨层类型、常量、错误和 URL 工具
```

运行时数据流：

```text
chrome.idle / alarm / 用户操作
              │
              ▼
   background service worker
              │
              ▼
   core：规则求值 → 清理计划 → 历史快照
              │
              ▼
   chrome.tabs / chrome.storage
              ▲
              │
   popup / dashboard（类型化消息）
```

几个关键设计：

- **`core` 不导入 `chrome.*`**：输入是标签快照、窗口/分组快照、策略和当前时间，输出是事实、命中结果、清理计划和恢复计划。
- **`background` 是唯一组合根**：监听空闲、锁屏、alarm 和 UI 消息，读取状态，调用 core，再写回存储。
- **UI 不直接关闭标签页**：清理、恢复、策略和设置等写操作全部通过类型化消息交给 service worker。
- **能力检测与降级**：运行时检测 `lastAccessed`、`frozen`、`tabGroups`、`sessions` 是否可用；不可用的事实在编辑器中禁用，包含这些事实的策略会暂停自动清理。
- **历史分片存储**：`history:index` 保存摘要，`history:item:<id>` 保存完整记录，避免每次更新重写全部历史。
- **临时会话 ID**：浏览器会话 ID 存在 `chrome.storage.session`，用于恢复时正确区分原窗口，避免浏览器重启后 `windowId` 复用导致错误合并。
- **可选配置云同步**：`src/core/sync` 放纯逻辑（HLC 时钟、记录编解码、逐字段/逐策略 LWW 合并）；`src/background/config-sync.ts` 负责本地变更检测、远端校验、配额预检、防抖/重试和写回本机。远端只用 `chrome.storage.sync` 的 `tds:` key，同步元数据存在本机 `sync:state`；关闭历史等本地数据不进入该命名空间。

## 开发

```bash
npm ci
npm run icons
npm run dev
```

`npm run dev` 会持续监听源码并重新构建 `dist/`，但浏览器不会自动重载扩展。每次构建完成后，在 `chrome://extensions` 中点击 Tab Dormancy 的“重新加载”；如果仪表盘已经打开，再刷新页面。

常用命令：

| 命令 | 说明 |
|---|---|
| `npm run dev` | Vite watch 构建 |
| `npm run build` | 单次构建，并检查产物和体积预算 |
| `npm run typecheck` | TypeScript 检查 |
| `npm run lint` | Biome 检查 |
| `npm test` | 单元与集成测试 |
| `npm run test:e2e` | 构建后运行 Playwright E2E |
| `npm run verify` | typecheck + lint + test + build |
| `npm run package` | 构建并生成发布 ZIP |
| `npm run package:zip` | 只打包现有 `dist/` |

E2E 需要先安装浏览器：

```bash
npx playwright install chromium
npm run test:e2e
```

`npm run test:e2e` 使用带界面的 Chromium；Linux CI 中需要通过 `xvfb-run` 运行。

## 打包

```bash
npm run package
```

输出：

```text
release/
  tab-dormancy-vX.Y.Z.zip
  SHA256SUMS
```

ZIP 内是 `dist/` 的内容，`manifest.json` 位于压缩包根目录。打包时会校验：

- `package.json` 与 `dist/manifest.json` 的版本一致；
- 传入 `--tag` 时，tag 与版本一致；
- 构建产物完整，并通过 JS/CSS 体积门禁。

## 发布流水线

推送 `v*` tag 时，`Release` workflow 会依次运行构建测试、上传 GitHub Release、并行提交 Edge 和 Chrome 商店。三个发布目标各自独立成 job，某一商店失败时可以只重试该商店。

也可以在 Actions 中手动触发 `Release` workflow，填写已有 tag 和 `target`：

- `all`：GitHub Release + Edge + Chrome
- `stores`：只发布 Edge + Chrome
- `chrome`：只提交 Chrome Web Store
- `edge`：只提交 Microsoft Edge Add-ons
- `github-release`：只上传 GitHub Release 资源

`prepare` job 每次都会从该 tag 重新执行校验、E2E、打包，并把 ZIP 与 `SHA256SUMS` 传给后续 job，不会再重复打包或提交已经成功的商店。
