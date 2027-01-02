import { describe, expect, it, vi } from 'vitest';
import { TabDormancyService } from '../../src/background/service';
import { Repo } from '../../src/platform/storage';
import type { Strategy } from '../../src/shared/types';
import { defined } from '../helpers/assert-defined';
import { FakeBrowser } from './fake-browser';

const now = 1_000_000_000;
const minute = 60_000;

function setup() {
  const browser = new FakeBrowser();
  const repo = new Repo(browser.storageLocal, browser.storageSession, () => now);
  let counter = 0;
  const service = new TabDormancyService({
    browser,
    repo,
    now: () => now,
    id: () => `id-${counter++}`,
    userAgent: () => 'Mozilla/5.0 Chrome/132.0.0.0',
  });
  return { browser, repo, service };
}

async function seedTabs(browser: FakeBrowser) {
  const old = browser.addTab({ url: 'https://example.com/old', lastAccessed: now - 5_000 * minute });
  const recent = browser.addTab({ url: 'https://example.com/recent', lastAccessed: now - 10 * minute });
  return { old, recent };
}

describe('cleanup pipeline', () => {
  it('writes history before closing and clears the lock', async () => {
    const { browser, repo, service } = setup();
    await service.bootstrap();
    const { old, recent } = await seedTabs(browser);

    const result = await service.runCleanup('manual');
    expect(result.closed).toBe(1);
    expect(await browser.getTab(defined(old.id, 'old tab id'))).toBeNull();
    expect(await browser.getTab(defined(recent.id, 'recent tab id'))).not.toBeNull();

    const index = await repo.getHistoryIndex();
    expect(index).toHaveLength(1);
    expect(index[0]?.status).toBe('closed');
    await vi.waitFor(async () => {
      expect(await repo.getCleanupLock()).toBeNull();
      expect(await repo.getCleanupRun()).toBeNull();
      expect((await repo.getLastCleanup())?.closed).toBe(1);
    });
  });

  it('closes nothing when history cannot be written', async () => {
    const { browser, repo, service } = setup();
    await service.bootstrap();
    const { old } = await seedTabs(browser);
    vi.spyOn(repo, 'beginCleanup').mockRejectedValueOnce(new Error('disk full'));

    await expect(service.runCleanup('manual')).rejects.toMatchObject({ code: 'STORAGE_FAILED' });
    expect(await browser.getTab(defined(old.id, 'old tab id'))).not.toBeNull();
  });

  it('skips a tab whose url changed after planning', async () => {
    const { browser, repo, service } = setup();
    await service.bootstrap();
    const { old } = await seedTabs(browser);
    const original = repo.beginCleanup.bind(repo);
    vi.spyOn(repo, 'beginCleanup').mockImplementation(async (input) => {
      const tab = browser.tabs.find((item) => item.id === old.id);
      if (tab) tab.url = 'https://example.com/changed';
      await original(input);
    });

    const result = await service.runCleanup('manual');
    expect(result.skipped).toBe(1);
    expect(await browser.getTab(defined(old.id, 'old tab id'))).not.toBeNull();
  });

  it('closes all matched tabs with one batch remove call', async () => {
    const { browser, service } = setup();
    await service.bootstrap();
    browser.addTab({ url: 'https://example.com/recent', lastAccessed: now - 10 * minute });
    const old = [
      browser.addTab({ url: 'https://example.com/1', lastAccessed: now - 5_000 * minute }),
      browser.addTab({ url: 'https://example.com/2', lastAccessed: now - 5_001 * minute }),
      browser.addTab({ url: 'https://example.com/3', lastAccessed: now - 5_002 * minute }),
    ];
    const removeTabs = vi.spyOn(browser, 'removeTabs');
    const removeTab = vi.spyOn(browser, 'removeTab');
    const getTab = vi.spyOn(browser, 'getTab');

    const result = await service.runCleanup('manual');
    expect(result.closed).toBe(3);
    expect(result.failed).toBe(0);
    expect(result.skipped).toBe(0);
    expect(removeTabs).toHaveBeenCalledTimes(1);
    expect(removeTabs).toHaveBeenCalledWith(old.map((tab) => tab.id));
    expect(removeTab).not.toHaveBeenCalled();
    expect(getTab).not.toHaveBeenCalled();
  });

  it('reconciles a partial batch failure and retries the remaining tabs in one batch', async () => {
    const { browser, service } = setup();
    await service.bootstrap();
    browser.addTab({ url: 'https://example.com/recent', lastAccessed: now - 10 * minute });
    const old = [
      browser.addTab({ url: 'https://example.com/1', lastAccessed: now - 5_000 * minute }),
      browser.addTab({ url: 'https://example.com/2', lastAccessed: now - 5_001 * minute }),
      browser.addTab({ url: 'https://example.com/3', lastAccessed: now - 5_002 * minute }),
    ];
    const original = browser.removeTabs.bind(browser);
    const calls: number[][] = [];
    vi.spyOn(browser, 'removeTabs').mockImplementation(async (ids) => {
      calls.push([...ids]);
      if (calls.length === 1) {
        const first = ids[0];
        if (first !== undefined) browser.tabs = browser.tabs.filter((tab) => tab.id !== first);
        throw new Error('No tab with id: 999999');
      }
      await original(ids);
    });

    const result = await service.runCleanup('manual');
    expect(result.closed).toBe(3);
    expect(result.failed).toBe(0);
    expect(calls).toEqual([old.map((tab) => tab.id), old.slice(1).map((tab) => tab.id)]);
    for (const tab of old) expect(await browser.getTab(defined(tab.id, 'old tab id'))).toBeNull();
  });

  it('counts a tab that vanished before close as closed without removing it again', async () => {
    const { browser, repo, service } = setup();
    await service.bootstrap();
    const { old, recent } = await seedTabs(browser);
    const original = repo.beginCleanup.bind(repo);
    vi.spyOn(repo, 'beginCleanup').mockImplementation(async (input) => {
      browser.tabs = browser.tabs.filter((tab) => tab.id !== old.id);
      await original(input);
    });
    const removeTabs = vi.spyOn(browser, 'removeTabs');

    const result = await service.runCleanup('manual');
    expect(result.closed).toBe(1);
    expect(result.failed).toBe(0);
    expect(removeTabs).not.toHaveBeenCalled();
    expect(await browser.getTab(defined(recent.id, 'recent tab id'))).not.toBeNull();
  });

  it('keeps tabs matched by the protection list and allows clearing it', async () => {
    const { browser, repo, service } = setup();
    await service.bootstrap();
    browser.addTab({ url: 'https://example.com/recent', lastAccessed: now - 10 * minute });
    const internal = browser.addTab({ url: 'chrome://settings/profiles', lastAccessed: now - 1_000 * minute });
    const newTab = browser.addTab({ url: 'chrome://newtab/', lastAccessed: now - 1_000 * minute });
    const internalId = defined(internal.id, 'internal tab id');
    const newTabId = defined(newTab.id, 'new tab id');
    const oldTabs: Strategy = {
      id: '',
      name: 'Old tabs',
      builtin: false,
      expression: { type: 'condition', id: 'old', fact: 'lastActiveMinutes', op: 'gt', value: 60 },
      createdAt: now,
      updatedAt: now,
      lastPreviewHash: null,
      lastPreviewAt: null,
    };
    const savedStrategy = await service.saveStrategy(oldTabs, undefined);

    const first = await service.runCleanup('manual', savedStrategy.id);
    expect(first.closed).toBe(1);
    expect(await browser.getTab(newTabId)).toBeNull();
    expect(await browser.getTab(internalId)).not.toBeNull();
    expect((await repo.getHistoryIndex()).map((item) => item.url)).toEqual(['chrome://newtab/']);
    expect(await service.previewStrategy(savedStrategy)).toMatchObject({ matched: 0, protectedSkipped: 1 });

    await service.updateSettings({ protectedPatterns: [] });
    const second = await service.runCleanup('manual', savedStrategy.id);
    expect(second.closed).toBe(1);
    expect(await browser.getTab(internalId)).toBeNull();
    expect((await repo.getSettings()).protectedPatterns).toEqual([]);
    expect((await repo.getHistoryIndex()).map((item) => item.url).sort()).toEqual([
      'chrome://newtab/',
      'chrome://settings/profiles',
    ]);
  });

  it('leaves browser internal pages to explicit rules', async () => {
    const { browser, service } = setup();
    await service.bootstrap();
    browser.addTab({ url: 'https://example.com/recent', lastAccessed: now - 10 * minute });
    const internal = browser.addTab({ url: 'chrome://settings/profiles', lastAccessed: now - 5_000 * minute });
    const internalId = defined(internal.id, 'internal tab id');

    const result = await service.runCleanup('manual');
    expect(result.closed).toBe(0);
    expect(await browser.getTab(internalId)).not.toBeNull();
  });

  it('serves popup load and tabs overview from the same snapshot semantics', async () => {
    const { browser, service } = setup();
    await service.bootstrap();
    browser.addTab({ url: 'https://example.com/old', lastAccessed: now - 5_000 * minute });
    browser.addTab({ url: 'https://example.com/recent', lastAccessed: now - 10 * minute });
    await service.setQuickStrategies(['preset:mild']);

    const popup = await service.loadPopup();
    expect(popup.snapshot.activeStrategy.id).toBe('preset:standard');
    expect(popup.preview).toMatchObject({ matched: 1, totalManagedTabs: 2 });
    expect(popup.quick).toHaveLength(1);

    const overview = await service.tabsOverview();
    expect(overview.items).toHaveLength(2);
    expect(overview.preview).toMatchObject({ matched: 1, totalManagedTabs: 2 });
  });

  it('reports protected tabs in listTabs, previewCleanup and previewStrategy', async () => {
    const { browser, service } = setup();
    await service.bootstrap();
    browser.addTab({ url: 'https://example.com/old', lastAccessed: now - 1_000 * minute });
    browser.addTab({ url: 'chrome://settings/profiles', lastAccessed: now - 1_000 * minute });
    browser.addTab({ url: 'chrome://newtab/', lastAccessed: now - 1_000 * minute });
    browser.addTab({ url: 'chrome-extension://abc/page', lastAccessed: now - 1_000 * minute });
    browser.addTab({ url: 'blob:https://example.com/1', lastAccessed: now - 1_000 * minute });
    browser.addTab({ url: 'https://example.com/recent', lastAccessed: now - 10 * minute });
    const oldTabs: Strategy = {
      id: '',
      name: 'Old tabs',
      builtin: false,
      expression: { type: 'condition', id: 'old', fact: 'lastActiveMinutes', op: 'gt', value: 60 },
      createdAt: now,
      updatedAt: now,
      lastPreviewHash: null,
      lastPreviewAt: null,
    };
    const preview = await service.previewStrategy(oldTabs);
    expect(preview).toMatchObject({ matched: 2, protectedSkipped: 3, totalManagedTabs: 6 });
    const saved = await service.saveStrategy(oldTabs, preview.signature);
    await service.activateStrategy(saved.id);

    expect(await service.previewCleanup()).toMatchObject({
      matched: 2,
      protectedSkipped: 3,
      totalManagedTabs: 6,
    });
    const byUrl = new Map((await service.listTabs()).map((item) => [item.facts.url, item]));
    expect(byUrl.get('https://example.com/old')).toMatchObject({ matched: true, protectedBy: null });
    expect(byUrl.get('https://example.com/recent')).toMatchObject({ matched: false, protectedBy: null });
    expect(byUrl.get('chrome://newtab/')).toMatchObject({ matched: true, protectedBy: null });
    expect(byUrl.get('chrome://settings/profiles')).toMatchObject({
      matched: true,
      protectedBy: 'chrome://settings*',
    });
    expect(byUrl.get('chrome-extension://abc/page')).toMatchObject({
      matched: true,
      protectedBy: 'chrome-extension://*',
    });
    expect(byUrl.get('blob:https://example.com/1')).toMatchObject({ matched: true, protectedBy: 'blob:*' });
  });

  it('keeps protectedBy in listTabs when the active rule is disabled by capabilities', async () => {
    const { browser, service } = setup();
    await service.bootstrap();
    browser.addTab({ url: 'chrome://settings/profiles', lastAccessed: now - 1_000 * minute });
    const grouped: Strategy = {
      id: '',
      name: 'Grouped',
      builtin: false,
      expression: { type: 'condition', id: 'grouped', fact: 'grouped', op: 'is', value: true },
      createdAt: now,
      updatedAt: now,
      lastPreviewHash: null,
      lastPreviewAt: null,
    };
    const preview = await service.previewStrategy(grouped);
    const saved = await service.saveStrategy(grouped, preview.signature);
    await service.activateStrategy(saved.id);
    vi.spyOn(service, 'getCapabilities').mockResolvedValue({
      chromeMajor: 132,
      lastAccessed: true,
      frozen: true,
      tabGroups: false,
      sessions: true,
    });

    const [item] = await service.listTabs();
    expect(item).toMatchObject({ matched: false, trace: [], protectedBy: 'chrome://settings*' });
  });

  it('reports a removal failure and still closes other tabs', async () => {
    const { browser, service } = setup();
    await service.bootstrap();
    browser.addTab({ url: 'https://example.com/recent', lastAccessed: now - 10 * minute });
    const first = browser.addTab({ url: 'https://example.com/1', lastAccessed: now - 5_000 * minute });
    const second = browser.addTab({ url: 'https://example.com/2', lastAccessed: now - 5_001 * minute });
    const removeTabs = vi.spyOn(browser, 'removeTabs').mockRejectedValue(new Error('batch failed'));
    vi.spyOn(browser, 'removeTab').mockImplementation(async (tabId: number) => {
      if (tabId === first.id) throw new Error('cannot close');
      browser.tabs = browser.tabs.filter((tab) => tab.id !== tabId);
    });

    const result = await service.runCleanup('manual');
    expect(result.closed).toBe(1);
    expect(result.failed).toBe(1);
    expect(removeTabs).toHaveBeenCalledTimes(1);
    expect(await browser.getTab(defined(first.id, 'first tab id'))).not.toBeNull();
    expect(await browser.getTab(defined(second.id, 'second tab id'))).toBeNull();
  });
});
