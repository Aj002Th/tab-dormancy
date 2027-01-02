import { TAB_GROUP_ID_NONE } from '../shared/constants';
import type { TabFacts } from '../shared/types';
import { urlFacts } from '../shared/url';

export type FactsInput = {
  tabs: chrome.tabs.Tab[];
  windows: chrome.windows.Window[];
  groups: chrome.tabGroups.TabGroup[];
  now: number;
};

export type ManagedFacts = {
  tabs: chrome.tabs.Tab[];
  facts: Map<number, TabFacts>;
  groups: Map<number, chrome.tabGroups.TabGroup>;
  normalWindowIds: Set<number>;
};

function normalWindowIdsOf(windows: chrome.windows.Window[]): Set<number> {
  return new Set(
    windows
      .filter((window) => window.type === 'normal' && !window.incognito && typeof window.id === 'number')
      .map((window) => window.id as number),
  );
}

function filterManagedTabs(tabs: chrome.tabs.Tab[], normalWindowIds: Set<number>): chrome.tabs.Tab[] {
  return tabs.filter((tab) => {
    if (typeof tab.id !== 'number' || typeof tab.windowId !== 'number') return false;
    if (!normalWindowIds.has(tab.windowId)) return false;
    return (tab.url ?? tab.pendingUrl ?? '') !== '';
  });
}

export function managedTabs(input: Pick<FactsInput, 'tabs' | 'windows'>): chrome.tabs.Tab[] {
  return filterManagedTabs(input.tabs, normalWindowIdsOf(input.windows));
}

export function buildManagedFacts(input: FactsInput): ManagedFacts {
  const normalWindowIds = normalWindowIdsOf(input.windows);
  const tabs = filterManagedTabs(input.tabs, normalWindowIds);
  const windows = new Map(input.windows.map((window) => [window.id, window]));
  const groups = new Map(input.groups.map((group) => [group.id, group]));
  const counts = new Map<number, number>();
  for (const tab of tabs) {
    counts.set(tab.windowId, (counts.get(tab.windowId) ?? 0) + 1);
  }

  const facts = new Map<number, TabFacts>();
  for (const tab of tabs) {
    const tabId = tab.id as number;
    const windowId = tab.windowId;
    const window = windows.get(windowId);
    const url = tab.url ?? tab.pendingUrl ?? '';
    const parsedUrl = urlFacts(url);
    const group = tab.groupId !== TAB_GROUP_ID_NONE ? groups.get(tab.groupId) : undefined;
    const lastAccessed = tab.lastAccessed;
    const lastActiveMinutes =
      typeof lastAccessed === 'number' && Number.isFinite(lastAccessed) && lastAccessed > 0
        ? Math.max(0, Math.floor((input.now - lastAccessed) / 60_000))
        : null;

    facts.set(tabId, {
      tabId,
      windowId,
      url,
      title: tab.title ?? '',
      domain: parsedUrl.domain,
      lastActiveMinutes,
      totalTabCount: tabs.length,
      windowTabCount: counts.get(windowId) ?? 0,
      pinned: tab.pinned === true,
      audible: tab.audible === true,
      active: tab.active === true,
      muted: tab.mutedInfo?.muted === true,
      discarded: tab.discarded === true,
      frozen: (tab as chrome.tabs.Tab & { frozen?: boolean }).frozen === true,
      grouped: tab.groupId !== TAB_GROUP_ID_NONE,
      groupCollapsed: group?.collapsed === true,
      windowFocused: window?.focused === true,
      onlyTabInWindow: (counts.get(windowId) ?? 0) === 1,
      newTabPage: parsedUrl.newTabPage,
      localFilePage: parsedUrl.localFilePage,
      groupTitle: group?.title ?? '',
    });
  }

  return { tabs, facts, groups, normalWindowIds };
}

export function buildFacts(input: FactsInput): Map<number, TabFacts> {
  return buildManagedFacts(input).facts;
}
