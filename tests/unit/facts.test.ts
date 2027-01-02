import { describe, expect, it } from 'vitest';
import { buildFacts, buildManagedFacts, managedTabs } from '../../src/core/facts';

const now = 1_000_000_000;

const tab = (partial: Partial<chrome.tabs.Tab>): chrome.tabs.Tab =>
  ({
    id: 1,
    windowId: 1,
    index: 0,
    url: 'https://example.com/a',
    title: 'A',
    pinned: false,
    audible: false,
    active: false,
    mutedInfo: { muted: false },
    discarded: false,
    groupId: -1,
    ...partial,
  }) as chrome.tabs.Tab;

const window = (partial: Partial<chrome.windows.Window>): chrome.windows.Window =>
  ({ id: 1, type: 'normal', incognito: false, focused: true, ...partial }) as chrome.windows.Window;

describe('buildFacts', () => {
  it('builds counts, focus and group facts', () => {
    const tabs = [
      tab({ id: 1, active: true, lastAccessed: now - 5 * 60_000 }),
      tab({ id: 2, lastAccessed: now - 90 * 60_000 }),
      tab({ id: 3, groupId: 7 }),
    ];
    const groups = [{ id: 7, title: '工作', color: 'blue', collapsed: true, windowId: 1 } as chrome.tabGroups.TabGroup];
    const facts = buildFacts({ tabs, windows: [window({})], groups, now });

    expect(facts.size).toBe(3);
    expect(facts.get(1)?.lastActiveMinutes).toBe(5);
    expect(facts.get(1)?.onlyTabInWindow).toBe(false);
    expect(facts.get(3)?.grouped).toBe(true);
    expect(facts.get(3)?.groupTitle).toBe('工作');
    expect(facts.get(3)?.groupCollapsed).toBe(true);
    expect(facts.get(1)?.windowFocused).toBe(true);
  });

  it('treats missing, zero and future lastAccessed as unknown', () => {
    const facts = buildFacts({
      tabs: [tab({ id: 1 }), tab({ id: 2, lastAccessed: 0 }), tab({ id: 3, lastAccessed: now + 60_000 })],
      windows: [window({})],
      groups: [],
      now,
    });
    expect(facts.get(1)?.lastActiveMinutes).toBeNull();
    expect(facts.get(2)?.lastActiveMinutes).toBeNull();
    expect(facts.get(3)?.lastActiveMinutes).toBe(0);
  });

  it('manages every tab in normal non-incognito windows with a URL', () => {
    const tabs = [
      tab({ id: 1, url: 'chrome://settings' }),
      tab({ id: 2, url: 'chrome://extensions' }),
      tab({ id: 3, url: 'file:///tmp/report.html' }),
      tab({ id: 4, url: 'https://example.com/a' }),
      tab({ id: 5, url: 'about:blank' }),
      tab({ id: 6, windowId: 2 }),
      tab({ id: 7, windowId: 3 }),
      tab({ id: 8, url: undefined, pendingUrl: undefined }),
      tab({ id: 9, url: 'chrome-extension://abc/page' }),
      tab({ id: 10, url: 'blob:https://example.com/1' }),
      tab({ id: 11, url: 'data:text/plain,hello' }),
      tab({ id: 12, url: 'view-source:https://example.com/a' }),
    ];
    const windows = [window({ id: 1 }), window({ id: 2, incognito: true }), window({ id: 3, type: 'popup' })];
    expect(managedTabs({ tabs, windows }).map((item) => item.id)).toEqual([1, 2, 3, 4, 5, 9, 10, 11, 12]);
    expect(buildFacts({ tabs, windows, groups: [], now }).size).toBe(9);
  });

  it('builds new tab and local file page facts', () => {
    const tabs = [
      tab({ id: 1, url: 'chrome://newtab/' }),
      tab({ id: 2, url: 'edge://newtab/' }),
      tab({ id: 3, url: 'chrome-search://local-ntp/local-ntp.html' }),
      tab({ id: 4, url: 'about:blank' }),
      tab({ id: 5, url: 'file:///tmp/report.html' }),
      tab({ id: 6, url: 'https://example.com/a' }),
    ];
    const facts = buildFacts({ tabs, windows: [window({})], groups: [], now });
    expect(facts.get(1)?.newTabPage).toBe(true);
    expect(facts.get(2)?.newTabPage).toBe(true);
    expect(facts.get(3)?.newTabPage).toBe(true);
    expect(facts.get(4)?.newTabPage).toBe(false);
    expect(facts.get(5)?.newTabPage).toBe(false);
    expect(facts.get(5)?.localFilePage).toBe(true);
    expect(facts.get(1)?.localFilePage).toBe(false);
    expect(facts.get(6)?.localFilePage).toBe(false);
  });

  it('builds managed tabs, groups and normal windows in one snapshot', () => {
    const tabs = [tab({ id: 1, windowId: 1, groupId: 7 }), tab({ id: 2, windowId: 2 }), tab({ id: 3, windowId: 3 })];
    const windows = [window({ id: 1 }), window({ id: 2, incognito: true }), window({ id: 3, type: 'popup' })];
    const groups = [
      { id: 7, title: 'Work', color: 'blue', collapsed: false, windowId: 1 } as chrome.tabGroups.TabGroup,
    ];
    const snapshot = buildManagedFacts({ tabs, windows, groups, now });
    expect(snapshot.tabs.map((item) => item.id)).toEqual([1]);
    expect(snapshot.facts.get(1)?.groupTitle).toBe('Work');
    expect(snapshot.groups.get(7)?.title).toBe('Work');
    expect([...snapshot.normalWindowIds]).toEqual([1]);
    expect(buildFacts({ tabs, windows, groups, now })).toEqual(snapshot.facts);
  });
});
