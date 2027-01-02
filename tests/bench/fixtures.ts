import type { Capabilities, ClosedTabSummary, Expr, Strategy } from '../../src/shared/types';

export const NOW = 1_800_000_000_000;

const HOSTS = [
  'docs.example.com',
  'mail.google.com',
  'github.com',
  'news.ycombinator.com',
  'reddit.com',
  'youtube.com',
  'notion.so',
  'figma.com',
  'linear.app',
  'slack.com',
];

export function makeCoreFixture(tabCount = 500, windowCount = 10, groupCount = 20) {
  const windows = Array.from(
    { length: windowCount },
    (_, index) =>
      ({
        id: index + 1,
        type: 'normal',
        incognito: false,
        focused: index === 0,
      }) as chrome.windows.Window,
  );
  const groups = Array.from(
    { length: groupCount },
    (_, index) =>
      ({
        id: 100 + index,
        title: `Group ${index}`,
        color: index % 2 === 0 ? 'blue' : 'grey',
        collapsed: index % 2 === 0,
        windowId: (index % windowCount) + 1,
      }) as chrome.tabGroups.TabGroup,
  );
  const tabs = Array.from({ length: tabCount }, (_, index) => {
    const isInternal = index % 17 === 0;
    const url = isInternal
      ? index % 34 === 0
        ? 'chrome://newtab/'
        : 'chrome://settings/profiles'
      : `https://${HOSTS[index % HOSTS.length]}/page/${index}`;
    return {
      id: index + 1,
      windowId: (index % windowCount) + 1,
      index: Math.floor(index / windowCount),
      url,
      title: index % 11 === 0 ? 'Important docs' : `Page ${index}`,
      pinned: index % 23 === 0,
      audible: index % 29 === 0,
      active: index % 13 === 0,
      mutedInfo: { muted: index % 31 === 0 },
      discarded: index % 19 === 0,
      groupId: index % 5 === 0 ? 100 + (index % groupCount) : -1,
      lastAccessed: NOW - (index % 97) * 60_000,
    } as chrome.tabs.Tab;
  });
  const expression: Expr = {
    type: 'all',
    id: 'root',
    children: [
      { type: 'condition', id: 'time', fact: 'lastActiveMinutes', op: 'gt', value: 60 },
      {
        type: 'not',
        id: 'not-pinned',
        child: { type: 'condition', id: 'pinned', fact: 'pinned', op: 'is', value: true },
      },
      {
        type: 'not',
        id: 'not-audible',
        child: { type: 'condition', id: 'audible', fact: 'audible', op: 'is', value: true },
      },
      {
        type: 'not',
        id: 'not-active',
        child: { type: 'condition', id: 'active', fact: 'active', op: 'is', value: true },
      },
      {
        type: 'not',
        id: 'not-grouped',
        child: { type: 'condition', id: 'grouped', fact: 'grouped', op: 'is', value: true },
      },
      {
        type: 'condition',
        id: 'domains',
        fact: 'domain',
        op: 'inDomainList',
        value: [...HOSTS],
      },
      { type: 'condition', id: 'glob', fact: 'url', op: 'matchesGlob', value: '*://*.google.com/*' },
      { type: 'condition', id: 'title', fact: 'title', op: 'contains', value: 'page' },
    ],
  };
  const strategy: Strategy = {
    id: 'bench:strategy',
    name: 'Benchmark strategy',
    builtin: false,
    expression,
    createdAt: NOW,
    updatedAt: NOW,
    lastPreviewHash: null,
    lastPreviewAt: null,
  };
  const caps: Capabilities = {
    chromeMajor: 132,
    lastAccessed: true,
    frozen: true,
    tabGroups: true,
    sessions: true,
  };
  return { tabs, windows, groups, strategy, caps };
}

export function makeHistoryFixture(count = 5_000): ClosedTabSummary[] {
  const triggers = ['idle', 'locked', 'manual'] as const;
  return Array.from({ length: count }, (_, index) => {
    const host = HOSTS[index % HOSTS.length] as string;
    return {
      id: `history-${index}`,
      url: `https://${host}/docs/${index}`,
      title: index % 3 === 0 ? `Docs report ${index % 50}` : `Page ${index}`,
      domain: host,
      closedAt: NOW - index * 60_000,
      trigger: triggers[index % triggers.length] as ClosedTabSummary['trigger'],
      status: index % 20 === 0 ? 'pending' : 'closed',
      restoredAt: index % 7 === 0 ? NOW - index * 30_000 : null,
    };
  });
}
