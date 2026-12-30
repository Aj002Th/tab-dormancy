import { readFile } from 'node:fs/promises';
import type { Page, Worker } from '@playwright/test';
import { defined } from '../helpers/assert-defined';
import { expect, test } from './fixtures';
import { chooseSelect } from './i18n-helpers';

async function seedStrategy(
  page: Page,
  expression: unknown,
  meta: { id?: string; name?: string } = {},
): Promise<string> {
  return page.evaluate(
    async ({ expr, id, name }) => {
      const strategy = {
        id,
        name,
        builtin: false,
        expression: expr,
        createdAt: 0,
        updatedAt: 0,
        lastPreviewHash: null,
        lastPreviewAt: null,
      };
      const preview = await chrome.runtime.sendMessage({ type: 'strategy.preview', strategy });
      if (!preview.ok) throw new Error(preview.message);
      const saved = await chrome.runtime.sendMessage({
        type: 'strategy.save',
        strategy,
        previewSignature: preview.data.signature,
      });
      if (!saved.ok) throw new Error(saved.message);
      const activated = await chrome.runtime.sendMessage({ type: 'strategy.activate', id: saved.data.id });
      if (!activated.ok) throw new Error(activated.message);
      return saved.data.id as string;
    },
    { expr: expression, id: meta.id ?? 'e2e', name: meta.name ?? 'E2E URL' },
  );
}

async function seedUrlStrategy(page: Page): Promise<void> {
  await seedStrategy(page, {
    type: 'any',
    id: 'e2e-root',
    children: [
      { type: 'condition', id: 'e2e-a', fact: 'url', op: 'matchesGlob', value: '*://127.0.0.1:4173/a*' },
      { type: 'condition', id: 'e2e-b', fact: 'url', op: 'matchesGlob', value: '*://127.0.0.1:4173/b*' },
    ],
  });
}

async function seedHistory(worker: Worker, id: string): Promise<void> {
  await worker.evaluate(async (recordId) => {
    const summary = {
      id: recordId,
      url: `https://seed.example.com/${recordId}`,
      title: `Seed ${recordId}`,
      domain: 'seed.example.com',
      closedAt: Date.now(),
      trigger: 'manual',
      status: 'closed',
      restoredAt: null,
    };
    const record = {
      ...summary,
      strategyId: 'preset:standard',
      strategyName: '标准',
      browserSessionId: 'e2e',
      windowId: 1,
      groupId: -1,
      groupTitle: '',
      groupColor: '',
      groupCollapsed: false,
      pinned: false,
      index: 0,
      sessionId: null,
      recovered: false,
    };
    await chrome.storage.local.set({ 'history:index': [summary], [`history:item:${recordId}`]: record });
  }, id);
}

test('idle/manual cleanup closes matching tabs and restores from history', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await seedUrlStrategy(dashboard);

  const keep = await context.newPage();
  await keep.goto('http://127.0.0.1:4173/keep');
  const a = await context.newPage();
  await a.goto('http://127.0.0.1:4173/a');
  const b = await context.newPage();
  await b.goto('http://127.0.0.1:4173/b');
  await keep.bringToFront();

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.getByTestId('popup-preview-count')).toHaveText('2');
  await popup.getByTestId('cleanup-button').click();
  await popup.getByTestId('confirm-cleanup').click();
  await expect(popup.getByTestId('undo-button')).toBeVisible();

  // After cleanup finishes the popup should hug its content: only the 16px
  // bottom padding may remain below the result box.
  await expect
    .poll(() =>
      popup.evaluate(() => {
        const root = document.querySelector('.popup');
        const last = root?.lastElementChild;
        if (!root || !last) return Number.POSITIVE_INFINITY;
        return Math.round(root.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom);
      }),
    )
    .toBeLessThanOrEqual(17);

  const worker = defined(context.serviceWorkers()[0], 'service worker');
  const urls = await worker.evaluate(async () => (await chrome.tabs.query({})).map((tab) => tab.url));
  expect(urls.some((url) => url?.includes('/a'))).toBe(false);
  expect(urls.some((url) => url?.includes('/b'))).toBe(false);

  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/history`);
  await expect(dashboard.getByTestId('history-total')).toContainText('2');
  await expect(dashboard.getByTestId('history-retention')).toContainText('最近 30 天');
  await expect(dashboard.getByTestId('history-retention')).toContainText('最多 5000 条');
  await expect(
    dashboard.getByText(
      '恢复到当前窗口时会尽量还原页面状态（如滚动位置、表单内容），无法还原时改为普通打开；重建原窗口时优先保证窗口和分组位置。',
    ),
  ).toBeVisible();
  const row = dashboard.locator('[data-testid^="history-row-"]').first();
  await row.locator('input[type="checkbox"]').check();
  await dashboard.getByTestId('history-restore').click();
  await expect
    .poll(async () => worker.evaluate(async () => (await chrome.tabs.query({})).map((tab) => tab.url)))
    .toEqual(expect.arrayContaining([expect.stringContaining('/a')]));
});

test('closes new tab pages matched by newTabPage without a scope switch', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await seedStrategy(dashboard, {
    type: 'condition',
    id: 'e2e-ntp',
    fact: 'newTabPage',
    op: 'is',
    value: true,
  });

  const ntp = await context.newPage();
  await ntp.goto('chrome://newtab/');

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.getByTestId('popup-preview-count')).toHaveText('1');
  await popup.getByTestId('cleanup-button').click();
  await popup.getByTestId('confirm-cleanup').click();
  await expect(popup.getByTestId('undo-button')).toBeVisible();

  const worker = defined(context.serviceWorkers()[0], 'service worker');
  await expect
    .poll(async () => {
      const urls = await worker.evaluate(async () => (await chrome.tabs.query({})).map((tab) => tab.url));
      return urls.some((url) => url?.includes('newtab'));
    })
    .toBe(false);
});

test('protection list keeps matching tabs open and reports skipped matches', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);
  const patterns = dashboard.getByTestId('settings-protected-patterns');
  await expect(patterns).toBeVisible();
  await patterns.fill(`${await patterns.inputValue()}\n*://127.0.0.1:4173/protected*`);
  await dashboard.getByTestId('settings-save').click();
  await expect(dashboard.getByTestId('settings-status')).toContainText('设置已保存');

  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await seedStrategy(dashboard, {
    type: 'condition',
    id: 'e2e-protection-rule',
    fact: 'url',
    op: 'matchesGlob',
    value: '*://127.0.0.1:4173/*',
  });

  const protectedTab = await context.newPage();
  await protectedTab.goto('http://127.0.0.1:4173/protected');
  const cleanable = await context.newPage();
  await cleanable.goto('http://127.0.0.1:4173/a');

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.getByTestId('popup-preview-count')).toHaveText('1');
  await expect(popup.getByTestId('popup-protected-skipped')).toContainText('1');
  await popup.getByTestId('cleanup-button').click();
  await popup.getByTestId('confirm-cleanup').click();
  await expect(popup.getByTestId('undo-button')).toBeVisible();

  const worker = defined(context.serviceWorkers()[0], 'service worker');
  await expect
    .poll(async () => {
      const urls = await worker.evaluate(async () => (await chrome.tabs.query({})).map((tab) => tab.url));
      return {
        hasProtected: urls.includes('http://127.0.0.1:4173/protected'),
        hasCleanable: urls.includes('http://127.0.0.1:4173/a'),
      };
    })
    .toEqual({ hasProtected: true, hasCleanable: false });
});

test('popup switches the active strategy and lists matched tabs', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await seedUrlStrategy(dashboard);

  const keep = await context.newPage();
  await keep.goto('http://127.0.0.1:4173/keep');
  const a = await context.newPage();
  await a.goto('http://127.0.0.1:4173/a');
  const b = await context.newPage();
  await b.goto('http://127.0.0.1:4173/b');
  await keep.bringToFront();

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.getByTestId('popup-preview-count')).toHaveText('2');
  await expect(popup.getByTestId('popup-sample')).toContainText('127.0.0.1');
  await expect(popup.getByTestId('popup-view-all')).toHaveCount(0);

  await chooseSelect(popup.getByTestId('popup-strategy'), 'preset:mild');
  await expect(popup.getByTestId('popup-strategy')).toHaveAttribute('data-value', 'preset:mild');
  await expect(popup.getByTestId('popup-empty')).toBeVisible();
  await expect(popup.getByTestId('cleanup-button')).toHaveCount(0);

  const worker = defined(context.serviceWorkers()[0], 'service worker');
  const active = await worker.evaluate(async () => {
    const stored = await chrome.storage.local.get('settings');
    return (stored.settings as { activeStrategyId: string }).activeStrategyId;
  });
  expect(active).toBe('preset:mild');
});

test('popup settings button has a comfortable target and accessible name', async ({ context, extensionId }) => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);

  const settings = popup.getByTestId('open-dashboard');
  await expect(settings).toHaveAttribute('aria-label', '打开控制台');
  await expect(settings).toHaveAttribute('title', '打开控制台');

  const box = await settings.boundingBox();
  expect(box).not.toBeNull();
  expect(box?.width).toBeGreaterThanOrEqual(36);
  expect(box?.height).toBeGreaterThanOrEqual(36);
});

test('tabs page shows strategy, readable status and expandable rows', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await seedUrlStrategy(dashboard);

  const keep = await context.newPage();
  await keep.goto('http://127.0.0.1:4173/keep');
  const a = await context.newPage();
  await a.goto('http://127.0.0.1:4173/a');
  const b = await context.newPage();
  await b.goto('http://127.0.0.1:4173/b');

  await dashboard.bringToFront();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/tabs`);

  await expect(dashboard.getByTestId('tabs-strategy')).toHaveText('E2E URL');

  const keepRow = dashboard.locator('.tab-row').filter({ hasText: 'Keep' });
  await expect(keepRow.locator('.tab-match')).toHaveText('保留');
  const aRow = dashboard.locator('.tab-row').filter({ hasText: 'Page A' });
  await expect(aRow.locator('.tab-match')).toHaveText('命中');

  await expect(dashboard.locator('[data-testid="tabs-window-filter"]')).toHaveCount(0);
  await expect(dashboard.locator('.tab-window')).toHaveCount(0);
  await expect(dashboard.locator('input[type="search"]')).toHaveAttribute('aria-label', '搜索标签页');

  const summary = aRow.locator('summary');
  expect(await summary.evaluate((element) => getComputedStyle(element, '::after').content)).not.toBe('none');
  await summary.click();
  await expect(aRow.locator('.tab-detail')).toBeVisible();
  await expect(aRow.locator('.tab-detail')).toContainText('规则判断');
});

test('tabs trace uses Chinese labels and aligned actual/expected columns', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/tabs`);

  const keep = await context.newPage();
  await keep.goto('http://127.0.0.1:4173/keep');
  await dashboard.bringToFront();
  await dashboard.reload();

  const keepRow = dashboard.locator('.tab-row').filter({ hasText: 'Keep' });
  await keepRow.locator('summary').click();
  const trace = keepRow.locator('.trace');
  await expect(trace).toContainText('距最后访问');
  await expect(trace).not.toContainText('lastActiveMinutes');
  await expect(trace).toContainText('实际');
  await expect(trace).toContainText('期望');
  await expect(trace).toContainText('否');

  const actualLefts = await trace
    .locator('.trace-actual')
    .evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().left)));
  const expectedLefts = await trace
    .locator('.trace-expected')
    .evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().left)));
  expect(actualLefts.length).toBeGreaterThan(1);
  expect(new Set(actualLefts).size).toBe(1);
  expect(new Set(expectedLefts).size).toBe(1);
});

test('custom strategy can be duplicated, previewed, saved and activated from the editor', async ({
  context,
  extensionId,
}) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/strategies`);
  await expect(dashboard.getByTestId('new-strategy')).toBeVisible();

  await dashboard.getByTestId('strategy-duplicate-preset:standard').click();
  await expect(dashboard.getByTestId('rule-editor')).toBeVisible();
  // Wait for the duplicate's debounced preview to settle so an in-flight response
  // cannot later overwrite the edited draft's preview with a stale signature.
  await expect(dashboard.getByTestId('rule-preview-count')).toBeVisible();

  const numberInput = dashboard.getByTestId('rule-editor').locator('input[type="number"]').first();
  await numberInput.fill('2');
  // The edit clears the preview and re-debounces; wait for the preview that truly
  // reflects the edited expression before saving.
  await expect(dashboard.getByTestId('rule-preview-count')).toHaveCount(0);
  await expect(dashboard.getByTestId('rule-preview-count')).toBeVisible();

  await dashboard.getByTestId('save-strategy').click();
  await expect(dashboard.getByTestId('activate-strategy')).toBeEnabled();
  await dashboard.getByTestId('activate-strategy').click();
  await expect(dashboard.locator('.banner-error')).toHaveCount(0);
  await expect(dashboard.locator('.strategy-card').last()).toContainText('标准 副本');
});

test('active unchanged strategy disables save actions until content changes', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await seedUrlStrategy(dashboard);
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/strategies`);

  const activeCard = dashboard.getByRole('button', { name: '选择策略 E2E URL' });
  await expect(activeCard).toHaveAttribute('aria-pressed', 'true');
  await expect(dashboard.getByTestId('rule-preview-count')).toBeVisible();

  const save = dashboard.getByTestId('save-strategy');
  const saveAndActivate = dashboard.getByTestId('activate-strategy');
  await expect(save).toBeDisabled();
  await expect(saveAndActivate).toBeDisabled();

  await dashboard.getByLabel('策略名称').fill('E2E URL 修改');
  await expect(save).toBeEnabled();
  await expect(saveAndActivate).toBeEnabled();
});

test('strategy editor clears stale preview errors after the expression becomes valid again', async ({
  context,
  extensionId,
}) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/strategies`);
  await dashboard.getByTestId('strategy-duplicate-preset:standard').click();
  await expect(dashboard.getByTestId('rule-editor')).toBeVisible();

  const editor = dashboard.getByTestId('rule-editor');
  for (let index = 0; index < 9; index += 1) {
    await editor.locator('.group-card').last().getByRole('button', { name: '+ 子组' }).click();
  }

  await expect(dashboard.getByText('表达式深度不能超过 8')).toBeVisible();

  await editor.locator('.group-card').last().getByRole('button', { name: '删除组' }).click();
  await expect(dashboard.locator('.banner-error')).toHaveCount(0);
});

test('strategy cards reflect active state and open the editor on click', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/strategies`);

  const activeCard = dashboard.getByTestId('strategy-card-preset:standard');
  const mildCard = dashboard.getByTestId('strategy-card-preset:mild');
  await expect(activeCard).toBeVisible();
  await expect(activeCard).toHaveClass(/selected/);
  const activeButton = activeCard.getByRole('button', { name: '启用中' });
  await expect(activeButton).toBeDisabled();
  await expect(activeButton).toHaveClass(/btn-active/);

  const standardSummary = activeCard.locator('.strategy-card-summary');
  await expect(standardSummary.locator('.strategy-card-primary')).toHaveText('超过 3 天未访问');
  await expect(standardSummary.locator('.strategy-card-tag-label')).toHaveText(['同时', '排除']);
  await expect(standardSummary.locator('.strategy-tag')).toHaveText([
    'URL 开头是 http 或 本地文件页',
    '已固定',
    '播放中',
    '当前激活',
    '标签组中',
  ]);

  await mildCard.click();
  await expect(mildCard).toHaveClass(/selected/);
  await expect(activeCard).not.toHaveClass(/selected/);
  await expect(dashboard.getByTestId('rule-editor')).toBeVisible();
  await expect(mildCard).toContainText('7 天');
  await expect(dashboard.getByTestId('save-strategy')).toHaveCount(0);

  await expect(dashboard.getByRole('button', { name: '编辑' })).toHaveCount(0);
  await expect(dashboard.getByRole('button', { name: '关闭' })).toHaveCount(0);

  const oneOptionSelects = await dashboard
    .getByTestId('rule-editor')
    .locator('select')
    .evaluateAll(
      (selects) =>
        selects.filter((select) => select instanceof HTMLSelectElement && select.options.length === 1).length,
    );
  expect(oneOptionSelects).toBe(0);
});

test('strategies page scrolls to the active card when entering', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await seedUrlStrategy(dashboard);
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/strategies`);

  const activeCard = dashboard.locator('.strategy-card.selected');
  await expect(activeCard).toContainText('E2E URL');
  await expect.poll(() => dashboard.evaluate(() => window.scrollY)).toBeGreaterThan(0);

  const editor = dashboard.locator('.editor-panel');
  const alignment = async (): Promise<number> => {
    const [cardBox, editorBox] = await Promise.all([activeCard.boundingBox(), editor.boundingBox()]);
    if (!cardBox || !editorBox) return Number.POSITIVE_INFINITY;
    return Math.abs(cardBox.y - editorBox.y);
  };
  await expect.poll(alignment).toBeLessThan(2);
});

test('editor aligns with the selected strategy card and scrolls it into view', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/strategies`);

  const editor = dashboard.locator('.editor-panel');
  const alignment = async (testId: string): Promise<number> => {
    const [cardBox, editorBox] = await Promise.all([dashboard.getByTestId(testId).boundingBox(), editor.boundingBox()]);
    if (!cardBox || !editorBox) return Number.POSITIVE_INFINITY;
    return Math.abs(cardBox.y - editorBox.y);
  };

  await expect.poll(() => alignment('strategy-card-preset:standard')).toBeLessThan(2);

  const aggressiveCard = dashboard.getByTestId('strategy-card-preset:aggressive');
  await aggressiveCard.click();
  await expect(aggressiveCard).toHaveClass(/selected/);
  await expect.poll(() => alignment('strategy-card-preset:aggressive')).toBeLessThan(2);
  await expect.poll(() => dashboard.evaluate(() => window.scrollY)).toBeGreaterThan(0);
});

test('creating a strategy shows a live draft card that can be cancelled', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/strategies`);

  await dashboard.getByTestId('new-strategy').click();

  const draftCard = dashboard.getByTestId('strategy-card-draft');
  await expect(draftCard).toBeVisible();
  await expect(draftCard).toHaveClass(/selected/);
  await expect(draftCard).toContainText('草稿');
  await expect(dashboard.locator('.strategy-card').last()).toHaveAttribute('data-testid', 'strategy-card-draft');
  await expect(draftCard.getByRole('button', { name: '取消' })).toHaveCount(0);

  await dashboard.getByLabel('策略名称').fill('临时策略');
  await expect(draftCard).toContainText('临时策略');
  await expect(draftCard.locator('.strategy-card-primary')).toHaveText('超过 3 天未访问');

  await dashboard.getByTestId('cancel-strategy').click();
  await expect(draftCard).toHaveCount(0);
  await expect(dashboard.getByTestId('strategy-card-preset:standard')).toHaveClass(/selected/);
});

test('strategy preview shows matching tab examples on hover', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/strategies`);

  const previewA = await context.newPage();
  await previewA.goto('http://127.0.0.1:4173/preview-a');
  const previewB = await context.newPage();
  await previewB.goto('http://127.0.0.1:4173/preview-b');
  await dashboard.bringToFront();

  await dashboard.getByTestId('new-strategy').click();
  const condition = dashboard.getByTestId('rule-editor').locator('.condition-row').first();
  await chooseSelect(condition.locator('[role="combobox"]').nth(1), 'gte');
  await condition.locator('input[type="number"]').fill('0');

  const previewCount = dashboard.getByTestId('rule-preview-count');
  await expect(previewCount).toContainText(/将关闭 [1-9]\d* 个标签/);
  await previewCount.hover();

  const sample = dashboard.getByTestId('rule-preview-sample');
  await expect(sample).toBeVisible();
  await expect(sample).toContainText('/preview-a');
  await expect(sample).toContainText('/preview-b');
  const sampleCount = await sample.locator('li').count();
  expect(sampleCount).toBeGreaterThan(0);
  expect(sampleCount).toBeLessThanOrEqual(5);
});

test('settings shows a load error and can retry', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.addInitScript(() => {
    const original = chrome.runtime.sendMessage;
    let failed = false;
    Object.defineProperty(chrome.runtime, 'sendMessage', {
      configurable: true,
      value: (message: { type?: string }, ...args: unknown[]) => {
        if (!failed && message?.type === 'state.get') {
          failed = true;
          return Promise.reject(new Error('模拟加载失败'));
        }
        return (original as (...rest: unknown[]) => unknown).apply(chrome.runtime, [message, ...args]);
      },
    });
  });

  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);
  await expect(dashboard.locator('.banner-error')).toHaveText('模拟加载失败');
  await expect(dashboard.getByText('正在加载设置…')).toHaveCount(0);

  await dashboard.getByTestId('settings-retry').click();
  await expect(dashboard.getByTestId('settings-idle')).toHaveValue('15');
  await expect(dashboard.locator('.banner-error')).toHaveCount(0);
});

test('settings save follows unsaved changes and clears stale notices', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);

  const idle = dashboard.getByTestId('settings-idle');
  const save = dashboard.getByTestId('settings-save');
  const status = dashboard.getByTestId('settings-status');
  await expect(idle).toHaveValue('15');
  await expect(save).toBeDisabled();
  await expect(status).toHaveText('');

  await idle.fill('20');
  await expect(save).toBeEnabled();
  await expect(status).toContainText('有未保存的更改');
  await save.click();
  await expect(status).toContainText('设置已保存');
  await expect(save).toBeDisabled();

  await idle.fill('21');
  await expect(status).not.toContainText('设置已保存');
  await expect(status).toContainText('有未保存的更改');
  await expect(save).toBeEnabled();
});

test('settings discards unsaved changes back to the saved values', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);

  const idle = dashboard.getByTestId('settings-idle');
  const theme = dashboard.getByTestId('settings-theme');
  const maxRecords = dashboard.getByTestId('settings-max-records');
  const lockEnabled = dashboard.getByTestId('settings-lock-enabled');
  const save = dashboard.getByTestId('settings-save');
  const discard = dashboard.getByTestId('settings-discard');
  const status = dashboard.getByTestId('settings-status');
  await expect(discard).toBeDisabled();

  await idle.fill('20');
  await chooseSelect(theme, 'dark');
  await maxRecords.fill('100');
  await lockEnabled.uncheck();
  await expect(discard).toBeEnabled();
  await expect(save).toBeEnabled();

  await discard.click();
  await expect(idle).toHaveValue('15');
  await expect(theme).toHaveAttribute('data-value', 'system');
  await expect(maxRecords).toHaveValue('5000');
  await expect(lockEnabled).toBeChecked();
  await expect(status).toContainText('已放弃未保存的修改');
  await expect(save).toBeDisabled();
  await expect(discard).toBeDisabled();

  await idle.fill('21');
  await expect(status).not.toContainText('已放弃未保存的修改');
  await expect(status).toContainText('有未保存的更改');
  await discard.click();
  await expect(idle).toHaveValue('15');

  await dashboard.getByRole('link', { name: '标签页', exact: true }).click();
  await expect(dashboard.getByRole('heading', { name: '标签页', exact: true })).toBeVisible();

  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);
  await expect(idle).toHaveValue('15');
  await expect(theme).toHaveAttribute('data-value', 'system');
  await expect(maxRecords).toHaveValue('5000');
});

test('settings asks before leaving with unsaved changes', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);
  await dashboard.getByTestId('settings-idle').fill('20');
  await expect(dashboard.getByTestId('settings-status')).toContainText('有未保存的更改');

  const prompts: string[] = [];
  dashboard.once('dialog', async (dialog) => {
    prompts.push(dialog.message());
    await dialog.dismiss();
  });
  await dashboard.getByRole('link', { name: '标签页', exact: true }).click();
  await expect(dashboard.getByRole('heading', { name: '设置', exact: true })).toBeVisible();
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain('未保存');

  dashboard.once('dialog', (dialog) => void dialog.accept());
  await dashboard.getByRole('link', { name: '标签页', exact: true }).click();
  await expect(dashboard.getByRole('heading', { name: '标签页', exact: true })).toBeVisible();

  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);
  await expect(dashboard.getByTestId('settings-idle')).toHaveValue('15');
  await dashboard.getByRole('link', { name: '诊断', exact: true }).click();
  await expect(dashboard.getByRole('heading', { name: '诊断', exact: true })).toBeVisible();
});

test('settings number fields can be cleared and invalid values are rejected', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);

  const idle = dashboard.getByTestId('settings-idle');
  const save = dashboard.getByTestId('settings-save');
  await expect(idle).toHaveValue('15');

  await idle.fill('');
  await expect(idle).toHaveValue('');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(dashboard.getByTestId('settings-status')).toContainText('空闲阈值需为 1–1440 分钟');

  await idle.fill('20');
  await expect(dashboard.getByTestId('settings-status')).not.toContainText('空闲阈值');
  await save.click();
  await expect(dashboard.getByTestId('settings-status')).toContainText('设置已保存');
  await expect(save).toBeDisabled();
});

test('settings disables saving while the update is in flight', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.addInitScript(() => {
    const original = chrome.runtime.sendMessage;
    Object.defineProperty(chrome.runtime, 'sendMessage', {
      configurable: true,
      value: async (message: { type?: string }, ...args: unknown[]) => {
        if (message?.type === 'settings.update') {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        return (original as (...rest: unknown[]) => unknown).apply(chrome.runtime, [message, ...args]);
      },
    });
  });

  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);
  const idle = dashboard.getByTestId('settings-idle');
  const save = dashboard.getByTestId('settings-save');
  await idle.fill('20');
  await save.click();
  await expect(save).toBeDisabled();
  await expect(save).toHaveText('保存中…');
  await expect(idle).toBeDisabled();
  await expect(dashboard.getByTestId('settings-retention')).toBeDisabled();
  await expect(dashboard.getByTestId('settings-lock-enabled')).toBeDisabled();
  await expect(dashboard.getByText('设置已保存')).toBeVisible();
  await expect(save).toHaveText('保存设置');
  await expect(save).toBeDisabled();
});

test('settings groups history retention and the history page shows the active policy', async ({
  context,
  extensionId,
}) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);

  await expect(dashboard.getByRole('heading', { name: '空闲清理' })).toBeVisible();
  await expect(dashboard.getByRole('heading', { name: '锁屏清理' })).toBeVisible();
  await expect(dashboard.getByRole('heading', { name: '关闭历史', exact: true })).toBeVisible();
  await expect(dashboard.getByRole('heading', { name: '浏览器支持' })).toHaveCount(0);

  const maxRecords = dashboard.getByTestId('settings-max-records');
  await expect(maxRecords).toHaveValue('5000');
  await dashboard.getByTestId('settings-retention').fill('7');
  await maxRecords.fill('120');
  await dashboard.getByTestId('settings-save').click();
  await expect(dashboard.getByText('设置已保存')).toBeVisible();

  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/history`);
  await expect(dashboard.getByTestId('history-retention')).toContainText('最近 7 天');
  await expect(dashboard.getByTestId('history-retention')).toContainText('最多 120 条');
});

test('diagnostics page shows browser capabilities outside settings', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);
  await expect(dashboard.getByRole('heading', { name: '浏览器支持' })).toHaveCount(0);

  await dashboard.getByRole('link', { name: '诊断', exact: true }).click();
  await expect(dashboard.getByRole('heading', { name: '诊断', exact: true })).toBeVisible();
  await expect(dashboard.getByTestId('diagnostics-status')).toHaveText('全部可用');
  await expect(dashboard.getByTestId('diagnostics-version')).toContainText('Chrome');
  await expect(dashboard.getByTestId('diagnostics-summary')).toContainText('规则中使用的全部能力均可用。');

  for (const key of ['lastAccessed', 'frozen', 'tabGroups', 'sessions']) {
    await expect(dashboard.getByTestId(`diagnostics-item-${key}`)).toContainText('可用');
  }
});

test('diagnostics shows install source and extension id', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard.html#/diagnostics`);
  await expect(page.getByTestId('diagnostics-install-type')).toHaveText('未打包（开发者加载）');
  await expect(page.getByTestId('diagnostics-extension-id')).toHaveText(extensionId);
});

test('strategy warnings appear on every dashboard page and refresh from storage', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/tabs`);
  await expect(dashboard.getByTestId('tabs-strategy')).toHaveText('标准');
  const worker = defined(context.serviceWorkers()[0], 'service worker');

  await worker.evaluate(async () => {
    const stored = await chrome.storage.local.get(['settings', 'strategies']);
    const draft = {
      id: 'e2e-unpreviewed',
      name: 'E2E 未预览',
      builtin: false,
      expression: {
        type: 'condition',
        id: 'e2e-unpreviewed-condition',
        fact: 'lastActiveMinutes',
        op: 'gt',
        value: 1440,
      },
      createdAt: 0,
      updatedAt: 0,
      lastPreviewHash: null,
      lastPreviewAt: null,
    };
    await chrome.storage.local.set({
      strategies: [...(stored.strategies as unknown[]), draft],
      settings: { ...(stored.settings as Record<string, unknown>), activeStrategyId: draft.id },
    });
  });

  const warning = dashboard.getByText('该策略尚未预览，自动清理不会执行。');
  await expect(warning).toBeVisible();

  await dashboard.getByRole('link', { name: '设置', exact: true }).click();
  await expect(warning).toBeVisible();

  await worker.evaluate(async () => {
    const stored = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({
      settings: { ...(stored.settings as Record<string, unknown>), activeStrategyId: 'preset:standard' },
    });
  });
  await expect(warning).toHaveCount(0);
});

test('settings theme applies to dashboard and popup', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.emulateMedia({ colorScheme: 'dark' });
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);

  const theme = dashboard.getByTestId('settings-theme');
  const background = () =>
    dashboard.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());

  await expect(theme).toHaveAttribute('data-value', 'system');
  await expect.poll(background).toBe('#111113');

  await chooseSelect(theme, 'light');
  await dashboard.getByTestId('settings-save').click();
  await expect(dashboard.getByText('设置已保存')).toBeVisible();
  await expect.poll(background).toBe('#fafafa');

  await chooseSelect(theme, 'dark');
  await dashboard.getByTestId('settings-save').click();
  await expect(dashboard.getByText('设置已保存')).toBeVisible();
  await expect.poll(background).toBe('#111113');
  await expect.poll(() => dashboard.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect.poll(() => popup.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
  expect(await popup.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim())).toBe(
    '#111113',
  );

  await dashboard.bringToFront();
  await chooseSelect(theme, 'system');
  await dashboard.getByTestId('settings-save').click();
  await expect(dashboard.getByText('设置已保存')).toBeVisible();
  await expect.poll(background).toBe('#111113');

  await dashboard.emulateMedia({ colorScheme: 'light' });
  await expect.poll(background).toBe('#fafafa');
});

test('settings restore defaults fills the form for review before saving', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);

  const idle = dashboard.getByTestId('settings-idle');
  const maxRecords = dashboard.getByTestId('settings-max-records');
  const save = dashboard.getByTestId('settings-save');
  const restore = dashboard.getByTestId('settings-restore-defaults');
  await expect(idle).toHaveValue('15');
  await expect(maxRecords).toHaveValue('5000');
  await expect(restore).toBeDisabled();

  await idle.fill('20');
  await save.click();
  await expect(dashboard.getByText('设置已保存')).toBeVisible();
  await expect(restore).toBeEnabled();

  await idle.fill('25');
  await restore.click();
  await dashboard.getByTestId('settings-confirm-action').click();
  await expect(idle).toHaveValue('15');
  await expect(maxRecords).toHaveValue('5000');
  await expect(dashboard.getByTestId('settings-lock-enabled')).toBeChecked();
  await expect(dashboard.getByText('已恢复默认值，点击“保存设置”后生效。')).toBeVisible();
  await expect(save).toBeEnabled();

  await save.click();
  await expect(dashboard.getByText('设置已保存')).toBeVisible();
  await expect(save).toBeDisabled();
  await dashboard.reload();
  await expect(idle).toHaveValue('15');
  await expect(maxRecords).toHaveValue('5000');
});

test('settings clear history replaces stale banners', async ({ context, extensionId }) => {
  const worker = defined(context.serviceWorkers()[0], 'service worker');
  await seedHistory(worker, 'settings-clear');

  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);

  const idle = dashboard.getByTestId('settings-idle');
  await idle.fill('');
  await dashboard.getByTestId('settings-save').click();
  await expect(dashboard.getByTestId('settings-status')).toContainText('空闲阈值需为 1–1440 分钟');

  await dashboard.getByTestId('settings-clear-history').click();
  await dashboard.getByTestId('settings-confirm-action').click();
  await expect(dashboard.getByTestId('settings-status')).toContainText('关闭历史已清空');
  await expect(dashboard.getByTestId('settings-status')).not.toContainText('空闲阈值');

  await idle.fill('20');
  await expect(dashboard.getByTestId('settings-status')).not.toContainText('关闭历史已清空');
  await expect(dashboard.getByTestId('settings-status')).toContainText('有未保存的更改');
});

test('history search, delete and clear work', async ({ context, extensionId }) => {
  const worker = defined(context.serviceWorkers()[0], 'service worker');
  await seedHistory(worker, 'seed-r1');

  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/history`);
  await expect(dashboard.getByTestId('history-total')).toContainText('1');
  await expect(dashboard.getByTestId('history-retention')).toContainText('最近 30 天');
  await expect(dashboard.getByTestId('history-retention')).toContainText('最多 5000 条');

  await dashboard.getByTestId('history-search').fill('seed');
  await expect(dashboard.getByTestId('history-row-seed-r1')).toBeVisible();
  await dashboard.getByTestId('history-search').fill('missing');
  await expect(dashboard.getByTestId('history-row-seed-r1')).toHaveCount(0);
  await dashboard.getByTestId('history-search').fill('seed');

  await dashboard.getByTestId('history-select-seed-r1').check();
  await dashboard.getByTestId('history-delete').click();
  await dashboard.getByTestId('history-confirm-action').click();
  await expect(dashboard.getByTestId('history-total')).toContainText('0');

  await seedHistory(worker, 'seed-r2');
  await dashboard.reload();
  await expect(dashboard.getByTestId('history-total')).toContainText('1');
  await dashboard.getByTestId('history-clear').click();
  await dashboard.getByTestId('history-confirm-action').click();
  await expect(dashboard.getByTestId('history-total')).toContainText('0');
});

test('settings exports and imports configuration', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);
  await dashboard.locator('.settings-sections').waitFor();

  const downloadPromise = dashboard.waitForEvent('download');
  await dashboard.getByTestId('settings-export').click();
  const download = await downloadPromise;
  const path = await download.path();
  expect(path).not.toBeNull();
  const exported = JSON.parse(await readFile(path as string, 'utf8')) as {
    app: string;
    settings: Record<string, unknown>;
  };
  expect(exported.app).toBe('tab-dormancy');

  const bundle = {
    ...exported,
    settings: { ...exported.settings, idleThresholdMinutes: 42, activeStrategyId: 'e2e-imported' },
    strategies: [
      {
        id: 'e2e-imported',
        name: 'Imported E2E',
        builtin: false,
        expression: {
          type: 'condition',
          id: 'imported-node',
          fact: 'lastActiveMinutes',
          op: 'gt',
          value: 60,
        },
        createdAt: 0,
        updatedAt: 0,
        lastPreviewHash: null,
        lastPreviewAt: null,
      },
    ],
  };
  await dashboard.getByTestId('settings-import-file').setInputFiles({
    name: 'config.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(bundle)),
  });
  await expect(dashboard.getByTestId('settings-import-confirm')).toBeVisible();
  await dashboard.getByTestId('settings-import-confirm').click();
  await expect(dashboard.getByTestId('settings-status')).toContainText('已导入 1 个策略');
  await expect(dashboard.getByTestId('settings-idle')).toHaveValue('42');

  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/strategies`);
  await expect(dashboard.getByText('Imported E2E')).toBeVisible();
});

test('cloud sync is enabled by default and an explicit opt-out persists', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);
  await dashboard.locator('.settings-sections').waitFor();

  const toggle = dashboard.getByTestId('settings-sync-enabled');
  const status = dashboard.getByTestId('settings-sync-status');
  await expect(toggle).toBeChecked();
  await expect(status).toContainText('已同步');

  await toggle.uncheck();
  await expect(toggle).not.toBeChecked();
  await expect(status).toContainText('未开启');

  await dashboard.reload();
  await dashboard.locator('.settings-sections').waitFor();
  await expect(dashboard.getByTestId('settings-sync-enabled')).not.toBeChecked();
  await expect(dashboard.getByTestId('settings-sync-status')).toContainText('未开启');

  await dashboard.getByTestId('settings-sync-enabled').check();
  await expect(dashboard.getByTestId('settings-sync-enabled')).toBeChecked();
  await expect(dashboard.getByTestId('settings-sync-status')).toContainText('已同步');
  await dashboard.reload();
  await dashboard.locator('.settings-sections').waitFor();
  await expect(dashboard.getByTestId('settings-sync-enabled')).toBeChecked();
  await expect(dashboard.getByTestId('settings-sync-status')).toContainText('已同步');
});

test('settings refreshes a clean form when background sync merges remote settings', async ({
  context,
  extensionId,
}) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);
  await dashboard.locator('.settings-sections').waitFor();
  await dashboard.getByTestId('settings-sync-enabled').check();
  await expect(dashboard.getByTestId('settings-sync-status')).toContainText('已同步');

  await dashboard.evaluate(async () => {
    await chrome.storage.sync.set({
      'tds:setting:idleThresholdMinutes': {
        c: [Date.now() + 60_000_000, 0, 'e2e-remote'],
        v: 42,
      },
    });
  });
  await expect(dashboard.getByTestId('settings-idle')).toHaveValue('42');
  await expect(dashboard.getByTestId('settings-sync-status')).toContainText('已同步');

  await dashboard.getByTestId('settings-idle').fill('99');
  await dashboard.evaluate(async () => {
    const clock = [Date.now() + 120_000_000, 0, 'e2e-remote-2'];
    await chrome.storage.sync.set({
      'tds:setting:idleThresholdMinutes': { c: clock, v: 43 },
      'tds:setting:lockDelayMinutes': { c: clock, v: 7 },
    });
  });
  await expect(dashboard.getByTestId('settings-lock-delay')).toHaveValue('7');
  await expect(dashboard.getByTestId('settings-idle')).toHaveValue('99');
  await dashboard.getByTestId('settings-discard').click();
  await expect(dashboard.getByTestId('settings-idle')).toHaveValue('43');
  await expect(dashboard.getByTestId('settings-lock-delay')).toHaveValue('7');
});

test('settings keeps select menus open when background sync updates settings', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);
  await dashboard.locator('.settings-sections').waitFor();
  await expect(dashboard.getByTestId('settings-sync-status')).toContainText('已同步');

  await dashboard.getByTestId('settings-theme').click();
  const darkOption = dashboard.locator('[role="option"][data-value="dark"]');
  await expect(darkOption).toBeVisible();

  await dashboard.evaluate(async () => {
    await chrome.storage.sync.set({
      'tds:setting:lockDelayMinutes': {
        c: [Date.now() + 60_000_000, 0, 'e2e-menu'],
        v: 5,
      },
    });
  });
  await expect(dashboard.getByTestId('settings-lock-delay')).toHaveValue('5');
  await expect(darkOption).toBeVisible();
  await darkOption.click();
  await expect(dashboard.getByTestId('settings-theme')).toHaveAttribute('data-value', 'dark');
});

test('settings locks configuration fields while a sync action is in flight', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.addInitScript(() => {
    const original = chrome.runtime.sendMessage;
    Object.defineProperty(chrome.runtime, 'sendMessage', {
      configurable: true,
      value: async (message: { type?: string }, ...args: unknown[]) => {
        if (message?.type === 'sync.enable') {
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
        return (original as (...rest: unknown[]) => unknown).apply(chrome.runtime, [message, ...args]);
      },
    });
  });
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);
  await dashboard.locator('.settings-sections').waitFor();
  const toggle = dashboard.getByTestId('settings-sync-enabled');
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect(toggle).not.toBeChecked();
  await expect(dashboard.getByTestId('settings-sync-status')).toContainText('未开启');
  await toggle.check();
  await expect(dashboard.getByTestId('settings-idle')).toBeDisabled();
  await expect(dashboard.getByTestId('settings-theme')).toBeDisabled();
  await expect(dashboard.getByTestId('settings-protected-patterns')).toBeDisabled();
  await expect(dashboard.getByTestId('settings-sync-status')).toContainText('正在同步');
  await expect(dashboard.getByTestId('settings-sync-status')).toContainText('已同步');
  await expect(dashboard.getByTestId('settings-idle')).toBeEnabled();
  await expect(dashboard.getByTestId('settings-theme')).toBeEnabled();
});

test('settings surfaces background sync errors, guards dirty forms and resets corrupt cloud data', async ({
  context,
  extensionId,
}) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);
  await dashboard.locator('.settings-sections').waitFor();
  const status = dashboard.getByTestId('settings-sync-status');
  await dashboard.getByTestId('settings-sync-enabled').check();
  await expect(status).toContainText('已同步');

  await dashboard.evaluate(async () => {
    await chrome.storage.sync.set({
      'tds:setting:theme': { c: [9_000_000_000_000, 0, 'e2e-corrupt'], v: 'sepia' },
    });
  });
  await expect(status).toContainText('云端同步数据损坏');
  await expect(dashboard.getByTestId('settings-sync-reset')).toBeVisible();

  await dashboard.getByTestId('settings-idle').fill('20');
  await expect(dashboard.getByTestId('settings-sync-retry')).toBeDisabled();
  await expect(dashboard.getByTestId('settings-sync-reset')).toBeDisabled();
  await dashboard.getByTestId('settings-discard').click();
  await expect(dashboard.getByTestId('settings-sync-reset')).toBeEnabled();

  await dashboard.getByTestId('settings-sync-reset').click();
  await expect(dashboard.getByTestId('settings-sync-reset-confirm')).toBeVisible();
  await dashboard.getByTestId('settings-sync-reset-confirm').click();
  await expect(status).toContainText('已同步');
  await expect(dashboard.getByTestId('settings-sync-reset')).toHaveCount(0);
});

test('popup shows the installed version', async ({ context, extensionId }) => {
  const manifest = JSON.parse(await readFile('dist/manifest.json', 'utf8')) as { version: string };
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.getByTestId('popup-version')).toHaveText(`v${manifest.version}`);
  await expect(popup.getByTestId('popup-dev-chip')).toHaveText('DEV');
  await expect(popup.getByRole('heading', { level: 1 })).toHaveAccessibleName(`Tab Dormancy v${manifest.version} DEV`);
});

test('unpacked build shows DEV markers in popup and dashboard', async ({ context, extensionId }) => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.getByTestId('popup-dev-chip')).toHaveText('DEV');

  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await expect(dashboard.getByTestId('sidebar-dev-chip')).toHaveText('DEV');
  await expect(dashboard).toHaveTitle('[DEV] Tab Dormancy · 控制台');
});

test('unpacked install sets DEV badge and unpacked tooltip', async ({ context }) => {
  const manifest = JSON.parse(await readFile('dist/manifest.json', 'utf8')) as { version: string };
  const worker = defined(
    context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker')),
    'service worker',
  );
  await expect.poll(() => worker.evaluate(() => chrome.action.getBadgeText({}))).toBe('DEV');
  await expect
    .poll(() => worker.evaluate(() => chrome.action.getTitle({})))
    .toBe(`Tab Dormancy (unpacked) v${manifest.version}`);
  const iconApplied = await worker.evaluate(async () => {
    try {
      await chrome.action.setIcon({
        path: {
          16: 'icons/dev-16.png',
          32: 'icons/dev-32.png',
          48: 'icons/dev-48.png',
          128: 'icons/dev-128.png',
        },
      });
      return true;
    } catch {
      return false;
    }
  });
  expect(iconApplied).toBe(true);
});

test('dashboard sidebar shows the version and repository link', async ({ context, extensionId }) => {
  const manifest = JSON.parse(await readFile('dist/manifest.json', 'utf8')) as { version: string };
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await expect(page.getByTestId('sidebar-version')).toHaveText(`v${manifest.version}`);
  await expect(page.getByTestId('sidebar-dev-chip')).toHaveText('DEV');
  const link = page.getByTestId('sidebar-repo-link');
  await expect(link).toHaveAttribute('href', 'https://github.com/Aj002Th/tab-dormancy');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noreferrer');
  await expect(link).toHaveAccessibleName('打开 GitHub 仓库');
});

test('diagnostics version is legible', async ({ context, extensionId }) => {
  const manifest = JSON.parse(await readFile('dist/manifest.json', 'utf8')) as { version: string };
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard.html#/diagnostics`);
  const version = page.locator('.support-product');
  await expect(version).toBeVisible();
  await expect(version).toHaveText(`Tab Dormancy v${manifest.version}`);
  const size = await version.evaluate((el) => getComputedStyle(el).fontSize);
  expect(size).toBe('13px');
});

const workExpression = {
  type: 'any',
  id: 'quick-root',
  children: [
    { type: 'condition', id: 'quick-a', fact: 'url', op: 'matchesGlob', value: '*://127.0.0.1:4173/a*' },
    { type: 'condition', id: 'quick-b', fact: 'url', op: 'matchesGlob', value: '*://127.0.0.1:4173/b*' },
  ],
};

test('quick cleanup runs only the chosen strategy and records its name', async ({ context, extensionId }) => {
  const a = await context.newPage();
  const b = await context.newPage();
  const c = await context.newPage();
  await a.goto('http://127.0.0.1:4173/a');
  await b.goto('http://127.0.0.1:4173/b');
  await c.goto('http://127.0.0.1:4173/c');

  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/strategies`);
  const workId = await seedStrategy(dashboard, workExpression, { name: 'Quick work' });

  // Seeding activates the new strategy, and the active strategy has no toggle:
  // hand the active role back to the standard preset first.
  await dashboard.evaluate(async () => {
    const activated = await chrome.runtime.sendMessage({ type: 'strategy.activate', id: 'preset:standard' });
    if (!activated.ok) throw new Error(activated.message);
  });
  await dashboard.reload();
  await dashboard.getByTestId(`strategy-quick-${workId}`).click();
  await expect(dashboard.getByTestId(`strategy-quick-${workId}`)).toHaveAttribute('aria-pressed', 'true');
  await expect(dashboard.getByTestId(`strategy-quick-${workId}`)).toHaveAccessibleName('快速清理：Quick work');
  await expect(dashboard.getByTestId('strategy-quick-preset:standard')).toHaveCount(0);

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.getByTestId(`popup-quick-count-${workId}`)).toHaveText('2 个');
  await popup.getByTestId(`popup-quick-clean-${workId}`).click();
  await expect(popup.getByTestId(`popup-quick-confirm-${workId}`)).toBeVisible();
  await expect(c).toHaveURL(/\/c$/);

  // All three quick buttons come from the shared .btn system: one radius, one
  // type scale, and a danger fill that differs from the neutral cancel.
  const looks = await popup.evaluate(() => {
    const pick = (selector: string) => {
      const node = document.querySelector(selector) as HTMLElement;
      const style = getComputedStyle(node);
      return { radius: style.borderRadius, fontSize: style.fontSize, background: style.backgroundColor };
    };
    return {
      clean: pick('[data-testid^="popup-quick-clean-"]'),
      cancel: pick('[data-testid^="popup-quick-cancel-"]'),
      confirm: pick('[data-testid^="popup-quick-confirm-"]'),
    };
  });
  expect(looks.clean.radius).toBe('8px');
  expect(looks.cancel.radius).toBe('8px');
  expect(looks.confirm.radius).toBe('8px');
  expect(looks.clean.fontSize).toBe(looks.confirm.fontSize);
  expect(looks.confirm.background).not.toBe(looks.cancel.background);
  await popup.waitForTimeout(300); // the row ignores a confirm click within 250ms of expanding
  await popup.getByTestId(`popup-quick-confirm-${workId}`).click();
  await expect(popup.getByText('已用「Quick work」关闭 2 个标签')).toBeVisible();
  await expect(c).toHaveURL(/\/c$/);

  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/history`);
  await expect(dashboard.locator('[data-testid^="history-row-"]').first()).toContainText('Quick work');
});

test('quick cleanup limit from settings disables further toggles', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);
  await dashboard.getByTestId('settings-quick-limit').fill('1');
  await dashboard.getByTestId('settings-save').click();
  await expect(dashboard.getByTestId('settings-status')).toContainText('设置已保存');

  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/strategies`);
  await dashboard.getByTestId('strategy-quick-preset:mild').click();
  await expect(dashboard.getByTestId('strategy-quick-preset:mild')).toHaveAttribute('aria-pressed', 'true');
  await expect(dashboard.getByTestId('strategy-quick-preset:aggressive')).toBeDisabled();
  await expect(dashboard.getByTestId('strategy-quick-preset:standard')).toHaveCount(0);
});

test('removing a quick item still works after the limit is lowered', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/strategies`);
  const extraId = await seedStrategy(dashboard, workExpression, { name: 'Extra work' });
  await dashboard.evaluate(async () => {
    const activated = await chrome.runtime.sendMessage({ type: 'strategy.activate', id: 'preset:standard' });
    if (!activated.ok) throw new Error(activated.message);
  });

  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);
  await dashboard.getByTestId('settings-quick-limit').fill('3');
  await dashboard.getByTestId('settings-save').click();
  await expect(dashboard.getByTestId('settings-status')).toContainText('设置已保存');

  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/strategies`);
  for (const id of ['preset:mild', 'preset:aggressive', extraId]) {
    await dashboard.getByTestId(`strategy-quick-${id}`).click();
    await expect(dashboard.getByTestId(`strategy-quick-${id}`)).toHaveAttribute('aria-pressed', 'true');
  }

  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);
  await dashboard.getByTestId('settings-quick-limit').fill('1');
  await dashboard.getByTestId('settings-save').click();
  await expect(dashboard.getByTestId('settings-status')).toContainText('设置已保存');

  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/strategies`);
  await dashboard.getByTestId('strategy-quick-preset:mild').click();
  await expect(dashboard.getByTestId('strategy-quick-preset:mild')).toHaveAttribute('aria-pressed', 'false');
  await expect(dashboard.getByTestId('strategy-quick-preset:aggressive')).toHaveAttribute('aria-pressed', 'true');
  await expect(dashboard.getByTestId(`strategy-quick-${extraId}`)).toHaveAttribute('aria-pressed', 'true');
});

test('a quick item survives switching the active strategy away and back', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#/strategies`);
  const workId = await seedStrategy(dashboard, workExpression, { name: 'Round trip' });

  const activate = async (id: string) => {
    await dashboard.evaluate(async (strategyId) => {
      const activated = await chrome.runtime.sendMessage({ type: 'strategy.activate', id: strategyId });
      if (!activated.ok) throw new Error(activated.message);
    }, id);
    await dashboard.reload();
  };

  await activate('preset:standard');
  await dashboard.getByTestId(`strategy-quick-${workId}`).click();
  await expect(dashboard.getByTestId(`strategy-quick-${workId}`)).toHaveAttribute('aria-pressed', 'true');

  // Making it active hides the switch without dropping the entry.
  await activate(workId);
  await expect(dashboard.getByTestId(`strategy-quick-${workId}`)).toHaveCount(0);

  await activate('preset:standard');
  await expect(dashboard.getByTestId(`strategy-quick-${workId}`)).toHaveAttribute('aria-pressed', 'true');

  await activate(workId);
  await activate('preset:standard');
  await expect(dashboard.getByTestId(`strategy-quick-${workId}`)).toHaveAttribute('aria-pressed', 'true');
});
