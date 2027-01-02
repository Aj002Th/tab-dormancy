import { describe, expect, it } from 'vitest';
import { Repo } from '../../src/platform/storage';
import { DEFAULT_PROTECTED_PATTERNS, DEFAULT_SETTINGS, STORAGE_KEYS } from '../../src/shared/constants';
import type { ClosedTabRecord, ClosedTabSummary, LocalSyncState, Strategy } from '../../src/shared/types';
import { MemoryStorage } from '../helpers/memory-storage';

const now = 1_000_000;

const repo = () => {
  const local = new MemoryStorage();
  const session = new MemoryStorage();
  return { local, session, repo: new Repo(local, session, () => now) };
};

const summary: ClosedTabSummary = {
  id: 'r1',
  url: 'https://example.com',
  title: 'Example',
  domain: 'example.com',
  closedAt: now,
  trigger: 'idle',
  status: 'pending',
  restoredAt: null,
};

const record: ClosedTabRecord = {
  ...summary,
  strategyId: 'preset:standard',
  strategyName: '标准',
  browserSessionId: 's1',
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

const strategy: Strategy = {
  id: 'custom:1',
  name: '自定义',
  builtin: false,
  expression: { type: 'condition', id: 'c', fact: 'pinned', op: 'is', value: true },
  createdAt: now,
  updatedAt: now,
  lastPreviewHash: null,
  lastPreviewAt: null,
};

describe('Repo', () => {
  it('returns and persists defaults for missing settings', async () => {
    const { repo: store } = repo();
    expect(await store.getSettings()).toEqual(DEFAULT_SETTINGS);
    expect(await store.getSettings()).toEqual(DEFAULT_SETTINGS);
    await store.setSettings({ ...DEFAULT_SETTINGS, idleThresholdMinutes: 30 });
    expect((await store.getSettings()).idleThresholdMinutes).toBe(30);
  });

  it('migrates legacy settings without resetting other values', async () => {
    const { local, repo: store } = repo();
    const legacy = {
      idleThresholdMinutes: 42,
      lockCleanupEnabled: false,
      lockDelayMinutes: 3,
      historyRetentionDays: 7,
      activeStrategyId: 'preset:mild',
    };
    await local.set({ [STORAGE_KEYS.settings]: legacy });

    const migrated = {
      ...legacy,
      historyMaxRecords: DEFAULT_SETTINGS.historyMaxRecords,
      quickStrategyIds: [],
      quickCleanupLimit: 4,
      theme: 'system',
      language: 'system',
      protectedPatterns: [...DEFAULT_PROTECTED_PATTERNS],
    };
    expect(await store.getSettings()).toEqual(migrated);
    expect((await local.get(STORAGE_KEYS.settings))[STORAGE_KEYS.settings]).toEqual(migrated);
    const keys = Object.keys(local.data).filter((key) => key.startsWith(STORAGE_KEYS.chaosPrefix));
    expect(keys).toHaveLength(0);
  });

  it('preserves an intentionally empty protection list', async () => {
    const { local, repo: store } = repo();
    await local.set({ [STORAGE_KEYS.settings]: { ...DEFAULT_SETTINGS, protectedPatterns: [] } });
    expect((await store.getSettings()).protectedPatterns).toEqual([]);
  });

  it('repairs a malformed protection list without resetting other settings', async () => {
    const { local, repo: store } = repo();
    await local.set({
      [STORAGE_KEYS.settings]: { ...DEFAULT_SETTINGS, theme: 'dark', protectedPatterns: ['not a domain'] },
    });
    const settings = await store.getSettings();
    expect(settings.protectedPatterns).toEqual([...DEFAULT_PROTECTED_PATTERNS]);
    expect(settings.theme).toBe('dark');
  });

  it('reads, writes and quarantines local sync state', async () => {
    const { local, repo: store } = repo();
    expect(await store.readSyncState()).toEqual({ state: null, corrupt: false });

    const state: LocalSyncState = {
      version: 1,
      enabled: true,
      deviceId: 'device-a',
      hlc: { millis: 10, counter: 2 },
      knownSettings: { ...DEFAULT_SETTINGS, protectedPatterns: [...DEFAULT_PROTECTED_PATTERNS] },
      knownStrategies: {},
      clocks: { settings: {}, strategies: {} },
      pending: true,
      lastSyncedAt: null,
      lastError: null,
      usedBytes: null,
    };
    await store.setSyncState(state);
    expect(await store.readSyncState()).toEqual({ state, corrupt: false });

    await local.set({ [STORAGE_KEYS.syncState]: { version: 1, enabled: 'yes' } });
    expect(await store.readSyncState()).toEqual({ state: null, corrupt: true });
    const backups = Object.keys(local.data).filter((key) => key.startsWith(STORAGE_KEYS.chaosPrefix));
    expect(backups).toHaveLength(1);
    expect(local.data[backups[0] ?? '']).toEqual({ version: 1, enabled: 'yes' });
    expect(local.data[STORAGE_KEYS.syncState]).toBeUndefined();
    expect(await store.readSyncState()).toEqual({ state: null, corrupt: false });
  });

  it('normalizes unsupported themes to system', async () => {
    const { local, repo: store } = repo();
    await local.set({ [STORAGE_KEYS.settings]: { ...DEFAULT_SETTINGS, theme: 'sepia' } });
    expect((await store.getSettings()).theme).toBe('system');
  });

  it('defaults the quick cleanup list for settings written by older versions', async () => {
    const { local, repo: store } = repo();
    const { quickStrategyIds: _ignored, ...legacy } = DEFAULT_SETTINGS;
    await local.set({ [STORAGE_KEYS.settings]: legacy });
    expect((await store.getSettings()).quickStrategyIds).toEqual([]);
  });

  it('defaults and repairs the quick cleanup limit without resetting settings', async () => {
    const { local, repo: store } = repo();
    const { quickCleanupLimit: _ignored, ...legacy } = DEFAULT_SETTINGS;
    await local.set({ [STORAGE_KEYS.settings]: legacy });
    expect((await store.getSettings()).quickCleanupLimit).toBe(4);

    await local.set({ [STORAGE_KEYS.settings]: { ...DEFAULT_SETTINGS, quickCleanupLimit: 99, theme: 'dark' } });
    expect((await store.getSettings()).quickCleanupLimit).toBe(4);
    expect((await store.getSettings()).theme).toBe('dark');
  });

  it('repairs a malformed quick list without resetting other settings', async () => {
    const { local, repo: store } = repo();
    await local.set({
      [STORAGE_KEYS.settings]: {
        ...DEFAULT_SETTINGS,
        theme: 'dark',
        idleThresholdMinutes: 30,
        quickStrategyIds: ['a', 'a', 7, 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'],
      },
    });
    const settings = await store.getSettings();
    expect(settings.quickStrategyIds).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    expect(settings.theme).toBe('dark');
    expect(settings.idleThresholdMinutes).toBe(30);
  });

  it('backs up corrupt settings instead of throwing', async () => {
    const { local, repo: store } = repo();
    await local.set({ [STORAGE_KEYS.settings]: { nope: true } });
    expect(await store.getSettings()).toEqual(DEFAULT_SETTINGS);
    const keys = Object.keys(local.data).filter((key) => key.startsWith(STORAGE_KEYS.chaosPrefix));
    expect(keys).toHaveLength(1);
  });

  it('round-trips strategies, history and cleanup state', async () => {
    const { repo: store } = repo();
    await store.setStrategies([strategy]);
    expect(await store.getStrategies()).toEqual([strategy]);

    await store.setHistoryIndex([summary]);
    await store.setHistoryRecords([record]);
    expect(await store.getHistoryIndex()).toEqual([summary]);
    expect(await store.getHistoryRecords(['r1'])).toEqual([record]);

    await store.setCleanupLock({ runId: 'run', startedAt: now });
    expect(await store.getCleanupLock()).toEqual({ runId: 'run', startedAt: now });
    await store.clearCleanupLock();
    expect(await store.getCleanupLock()).toBeNull();

    await store.setCleanupRun({
      id: 'run',
      startedAt: now,
      trigger: 'idle',
      strategyId: strategy.id,
      browserSessionId: 's1',
      drafts: [record],
    });
    expect((await store.getCleanupRun())?.id).toBe('run');
    await store.clearCleanupRun();
    expect(await store.getCleanupRun()).toBeNull();

    await store.setLastCleanup({
      at: now,
      trigger: 'idle',
      closed: 1,
      failed: 0,
      skipped: 0,
      durationMs: 12,
      recordIds: ['r1'],
    });
    expect((await store.getLastCleanup())?.closed).toBe(1);

    await store.setBrowserSessionId('browser-1');
    expect(await store.getBrowserSessionId()).toBe('browser-1');
  });

  it('batches beginning and finishing a cleanup', async () => {
    const { repo: store } = repo();
    const run = {
      id: 'run',
      startedAt: now,
      trigger: 'idle' as const,
      strategyId: strategy.id,
      browserSessionId: 's1',
      drafts: [record],
    };
    await store.beginCleanup({ index: [summary], records: [record], run });
    expect(await store.getHistoryIndex()).toEqual([summary]);
    expect(await store.getHistoryRecords(['r1'])).toEqual([record]);
    expect(await store.getCleanupRun()).toEqual(run);

    const lastCleanup = {
      at: now,
      trigger: 'idle' as const,
      closed: 0,
      failed: 0,
      skipped: 0,
      durationMs: 1,
      recordIds: [],
    };
    await store.finishCleanup({
      index: [],
      records: [],
      removedRecordIds: ['r1'],
      lastCleanup,
    });
    expect(await store.getHistoryIndex()).toEqual([]);
    expect(await store.getHistoryRecords(['r1'])).toEqual([]);
    expect(await store.getCleanupRun()).toBeNull();
    expect(await store.getLastCleanup()).toEqual(lastCleanup);
  });

  it('completes a cleanup by recording the result and clearing run and lock', async () => {
    const { repo: store } = repo();
    await store.setCleanupLock({ runId: 'run', startedAt: now });
    await store.setCleanupRun({
      id: 'run',
      startedAt: now,
      trigger: 'manual',
      strategyId: strategy.id,
      browserSessionId: 's1',
      drafts: [record],
    });
    const lastCleanup = {
      at: now,
      trigger: 'manual' as const,
      closed: 1,
      failed: 0,
      skipped: 0,
      durationMs: 2,
      recordIds: ['r1'],
    };

    await store.completeCleanup(lastCleanup);

    expect(await store.getLastCleanup()).toEqual(lastCleanup);
    expect(await store.getCleanupRun()).toBeNull();
    expect(await store.getCleanupLock()).toBeNull();
  });

  it('deletes history items and their index entries', async () => {
    const { repo: store } = repo();
    await store.setHistoryIndex([summary]);
    await store.setHistoryRecords([record]);
    await store.deleteHistoryRecords(['r1']);
    await store.setHistoryIndex([]);
    expect(await store.getHistoryIndex()).toEqual([]);
    expect(await store.getHistoryRecords(['r1'])).toEqual([]);
  });

  it('migrates missing language to system and keeps explicit values', async () => {
    const { local, repo: store } = repo();
    const legacy = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
    delete legacy.language;
    await local.set({ [STORAGE_KEYS.settings]: legacy });
    expect((await store.getSettings()).language).toBe('system');
    await store.setSettings({ ...DEFAULT_SETTINGS, language: 'en' });
    expect((await store.getSettings()).language).toBe('en');
  });
});
