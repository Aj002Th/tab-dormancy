// @vitest-environment happy-dom
import { h, render } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '../../src/shared/i18n';
import type { CleanupPreview, TabListItem } from '../../src/shared/types';
import { TabsPage } from '../../src/ui/dashboard/TabsPage';

const facts = (overrides: Partial<TabListItem['facts']> = {}): TabListItem['facts'] => ({
  tabId: 1,
  windowId: 1,
  url: 'chrome://settings/profiles',
  title: 'Settings',
  domain: 'settings',
  lastActiveMinutes: 120,
  totalTabCount: 2,
  windowTabCount: 2,
  pinned: false,
  audible: false,
  active: false,
  muted: false,
  discarded: false,
  frozen: false,
  grouped: false,
  groupCollapsed: false,
  windowFocused: true,
  onlyTabInWindow: false,
  newTabPage: false,
  localFilePage: false,
  groupTitle: '',
  ...overrides,
});

const items: TabListItem[] = [
  {
    tab: { id: 1 } as chrome.tabs.Tab,
    facts: facts(),
    matched: true,
    trace: [],
    protectedBy: 'chrome://settings*',
  },
  {
    tab: { id: 2 } as chrome.tabs.Tab,
    facts: facts({ tabId: 2, url: 'https://example.com/', title: 'Example', domain: 'example.com' }),
    matched: false,
    trace: [],
    protectedBy: null,
  },
];

const preview: CleanupPreview = {
  matched: 0,
  sample: [],
  totalManagedTabs: 2,
  protectedSkipped: 1,
  strategyId: 'preset:standard',
  strategyName: '标准',
};

let container: HTMLDivElement | null = null;

afterEach(() => {
  if (container) {
    render(null, container);
    container.remove();
    container = null;
  }
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('tabs page protection state', () => {
  it('marks protected tabs and shows the skipped count', async () => {
    setLocale('zh');
    const listener = { addListener: vi.fn(), removeListener: vi.fn() };
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn(async (request: { type: string }) => {
          if (request.type === 'tabs.list') return { ok: true, data: items };
          if (request.type === 'cleanup.preview') return { ok: true, data: preview };
          return { ok: false, error: 'NOT_FOUND', message: 'unknown' };
        }),
      },
      tabs: {
        onActivated: listener,
        onCreated: listener,
        onRemoved: listener,
        onUpdated: listener,
      },
      windows: { onFocusChanged: listener },
    });
    container = document.createElement('div');
    document.body.append(container);
    render(h(TabsPage, {}), container);

    await vi.waitFor(() => {
      expect(container?.querySelector('.tab-match.protected')?.textContent).toBe('受保护');
    });
    expect(container?.querySelector('[data-testid="tab-protected-1"]')?.textContent).toBe(
      '命中保护名单：chrome://settings*',
    );
    expect(container?.querySelector('[data-testid="tabs-protected-skipped"]')?.textContent).toBe(
      '另有 1 个命中标签被保护名单跳过',
    );
  });
});
