import { describe, expect, it, vi } from 'vitest';
import { TabDormancyService } from '../../src/background/service';
import { encodeSyncRecord } from '../../src/core/sync/codec';
import {
  SYNC_META_KEY,
  SYNC_SETTING_FIELDS,
  SYNC_TOMBSTONE_TTL_MS,
  settingRecordKey,
  strategyRecordKey,
} from '../../src/core/sync/model';
import { Repo, type StorageArea } from '../../src/platform/storage';
import { ALARM_SYNC, type DEFAULT_SETTINGS, STORAGE_KEYS } from '../../src/shared/constants';
import type { Clock, Expr, Strategy, SyncStatus } from '../../src/shared/types';
import { defined } from '../helpers/assert-defined';
import { MemoryStorage } from '../helpers/memory-storage';
import { FakeBrowser } from './fake-browser';

const CHROME_132 = 'Mozilla/5.0 Chrome/132.0.0.0';
const CHROME_120 = 'Mozilla/5.0 Chrome/120.0.0.0';

type Device = {
  browser: FakeBrowser;
  repo: Repo;
  service: TabDormancyService;
  setNow: (value: number) => void;
  now: () => number;
};

function createDevice(remote: StorageArea, prefix: string, options: { now?: number; userAgent?: string } = {}): Device {
  const browser = new FakeBrowser();
  browser.storageSync = remote;
  let current = options.now ?? 1_000_000;
  let counter = 0;
  const repo = new Repo(browser.storageLocal, browser.storageSession, () => current);
  const service = new TabDormancyService({
    browser,
    repo,
    now: () => current,
    id: () => `${prefix}-${counter++}`,
    userAgent: () => options.userAgent ?? CHROME_132,
  });
  return {
    browser,
    repo,
    service,
    setNow: (value: number) => {
      current = value;
    },
    now: () => current,
  };
}

function conditionExpression(value = 60, nodeId = 'node-1'): Expr {
  return {
    type: 'condition',
    id: nodeId,
    fact: 'lastActiveMinutes',
    op: 'gt',
    value,
  };
}

function newStrategy(name: string, expression: Expr = conditionExpression()): Strategy {
  return {
    id: '',
    name,
    builtin: false,
    expression,
    createdAt: 0,
    updatedAt: 0,
    lastPreviewHash: null,
    lastPreviewAt: null,
  };
}

async function addStrategy(device: Device, name: string, options: { activate?: boolean; expression?: Expr } = {}) {
  const preview = await device.service.previewStrategy(newStrategy(name, options.expression));
  const saved = await device.service.saveStrategy(newStrategy(name, options.expression), preview.signature);
  if (options.activate) await device.service.activateStrategy(saved.id);
  return saved;
}

async function setupDevice(device: Device, status?: SyncStatus): Promise<SyncStatus> {
  await device.service.bootstrap();
  const result = await device.service.enableConfigSync();
  if (status) expect(result).toMatchObject(status);
  return result;
}

function tdsKeys(remote: MemoryStorage): string[] {
  return Object.keys(remote.data).filter((key) => key.startsWith('tds:'));
}

function randomText(length: number, seed = 1): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let state = seed >>> 0;
  let output = '';
  for (let index = 0; index < length; index += 1) {
    state = (state * 1_661_525 + 1_013_904_223) >>> 0;
    output += alphabet[state % alphabet.length];
  }
  return output;
}

function settingRecord(clock: Clock, value: unknown) {
  return { c: clock, v: value };
}

function strategyRecordValue(id: string, expression: unknown) {
  return {
    id,
    name: 'Remote strategy',
    builtin: false,
    expression,
    createdAt: 1,
    updatedAt: 1,
    lastPreviewHash: null,
    lastPreviewAt: null,
  };
}

describe('config sync integration', () => {
  it('enables cloud sync by default on first service start and publishes configuration', async () => {
    const remote = new MemoryStorage();
    const a = createDevice(remote, 'a');
    await a.service.bootstrap();
    await vi.waitFor(async () => {
      const status = await a.service.getSyncStatus();
      expect(status.enabled).toBe(true);
      expect(status.state).toBe('synced');
      expect(remote.data[SYNC_META_KEY]).toEqual({ v: 1 });
    });
    for (const field of SYNC_SETTING_FIELDS) {
      expect(remote.data[settingRecordKey(field)]).toBeDefined();
    }
    expect(a.browser.storageLocal.data[STORAGE_KEYS.syncState]).toMatchObject({ enabled: true });
  });

  it('keeps an explicit opt-out across service restarts', async () => {
    const remote = new MemoryStorage();
    const a = createDevice(remote, 'a', { now: 100_000 });
    await a.service.bootstrap();
    await a.service.syncNow();
    await a.service.disableConfigSync();
    const disabledRemote = JSON.stringify(remote.data);

    let counter = 0;
    const restarted = new TabDormancyService({
      browser: a.browser,
      repo: new Repo(a.browser.storageLocal, a.browser.storageSession, () => 200_000),
      now: () => 200_000,
      id: () => `a-restarted-${counter++}`,
      userAgent: () => CHROME_132,
    });
    await restarted.bootstrap();
    const status = await restarted.getSyncStatus();
    expect(status.enabled).toBe(false);
    expect(status.state).toBe('disabled');

    await restarted.updateSettings({ idleThresholdMinutes: 88 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(JSON.stringify(remote.data)).toBe(disabledRemote);
  });

  it('publishes local settings and no built-ins or history to an empty cloud', async () => {
    const remote = new MemoryStorage();
    const a = createDevice(remote, 'a');
    const status = await setupDevice(a);
    expect(status.enabled).toBe(true);
    expect(status.state).toBe('synced');
    expect(status.error).toBeNull();
    expect(status.lastSyncedAt).toBe(1_000_000);
    expect(remote.data[SYNC_META_KEY]).toEqual({ v: 1 });
    for (const field of SYNC_SETTING_FIELDS) {
      expect(remote.data[settingRecordKey(field)]).toBeDefined();
    }
    expect(Object.keys(remote.data).some((key) => key.startsWith('tds:strategy:'))).toBe(false);
    expect(Object.keys(remote.data).some((key) => key.startsWith('history:'))).toBe(false);
    expect(Object.keys(remote.data).some((key) => key.includes('preset:'))).toBe(false);
    expect(a.browser.storageLocal.data[STORAGE_KEYS.syncState]).toMatchObject({ enabled: true });
  });

  it('lets a fresh second device adopt synced settings and custom strategies', async () => {
    const remote = new MemoryStorage();
    const a = createDevice(remote, 'a');
    await setupDevice(a);
    await a.service.updateSettings({ idleThresholdMinutes: 30, theme: 'dark', language: 'en' });
    const strategy = await addStrategy(a, 'Shared rule', { activate: true });
    await a.service.syncNow();

    const b = createDevice(remote, 'b');
    const status = await setupDevice(b);
    expect(status.state).toBe('synced');
    const state = await b.service.getState();
    expect(state.settings.idleThresholdMinutes).toBe(30);
    expect(state.settings.theme).toBe('dark');
    expect(state.settings.language).toBe('en');
    expect(state.activeStrategy.id).toBe(strategy.id);
    expect(state.strategies.find((item) => item.id === strategy.id)?.name).toBe('Shared rule');
    expect(state.strategies.filter((item) => item.builtin)).toHaveLength(3);
  });

  it('merges first-enable local overrides and local strategies without clobbering untouched remote settings', async () => {
    const remote = new MemoryStorage();
    const a = createDevice(remote, 'a');
    await setupDevice(a);
    await a.service.updateSettings({ idleThresholdMinutes: 30, theme: 'dark' });
    const remoteStrategy = await addStrategy(a, 'Remote rule', { activate: true });
    await a.service.syncNow();

    const b = createDevice(remote, 'b', { now: 2_000_000 });
    await b.service.bootstrap();
    await b.service.updateSettings({ idleThresholdMinutes: 45 });
    const localStrategy = await addStrategy(b, 'Local rule');
    await b.service.enableConfigSync();
    await b.service.syncNow();
    await a.service.syncNow();
    await b.service.syncNow();

    const stateA = await a.service.getState();
    const stateB = await b.service.getState();
    for (const state of [stateA, stateB]) {
      expect(state.settings.idleThresholdMinutes).toBe(45);
      expect(state.settings.theme).toBe('dark');
      expect(state.strategies.find((item) => item.id === remoteStrategy.id)).toBeDefined();
      expect(state.strategies.find((item) => item.id === localStrategy.id)).toBeDefined();
      expect(state.activeStrategy.id).toBe(remoteStrategy.id);
    }
  });

  it('merges different fields and resolves same-field and same-strategy conflicts by later clock', async () => {
    const remote = new MemoryStorage();
    const a = createDevice(remote, 'a', { now: 100_000 });
    const b = createDevice(remote, 'b', { now: 100_000 });
    await setupDevice(a);
    await setupDevice(b);

    a.setNow(101_000);
    await a.service.updateSettings({ idleThresholdMinutes: 31 });
    await a.service.syncNow();

    b.setNow(102_000);
    await b.service.updateSettings({ lockDelayMinutes: 7 });
    await b.service.syncNow();

    await a.service.syncNow();
    expect((await a.service.getState()).settings.idleThresholdMinutes).toBe(31);
    expect((await a.service.getState()).settings.lockDelayMinutes).toBe(7);
    expect((await b.service.getState()).settings.idleThresholdMinutes).toBe(31);

    a.setNow(103_000);
    await a.service.updateSettings({ idleThresholdMinutes: 41 });
    await a.service.syncNow();
    b.setNow(104_000);
    await b.service.updateSettings({ idleThresholdMinutes: 49 });
    await b.service.syncNow();
    await a.service.syncNow();
    await b.service.syncNow();
    expect((await a.service.getState()).settings.idleThresholdMinutes).toBe(49);
    expect((await b.service.getState()).settings.idleThresholdMinutes).toBe(49);

    const shared = await addStrategy(a, 'Original');
    await a.service.syncNow();
    await b.service.syncNow();

    a.setNow(105_000);
    const aCopy = defined((await a.service.getState()).strategies.find((item) => item.id === shared.id));
    await a.service.saveStrategy({ ...aCopy, name: 'A edit' });
    await a.service.syncNow();

    b.setNow(106_000);
    const bCopy = defined((await b.service.getState()).strategies.find((item) => item.id === shared.id));
    await b.service.saveStrategy({ ...bCopy, name: 'B edit' });
    await b.service.syncNow();
    await a.service.syncNow();
    await b.service.syncNow();

    expect((await a.service.getState()).strategies.find((item) => item.id === shared.id)?.name).toBe('B edit');
    expect((await b.service.getState()).strategies.find((item) => item.id === shared.id)?.name).toBe('B edit');
  });

  it('resolves deletion versus edit by clock and does not resurrect tombstones', async () => {
    const remote = new MemoryStorage();
    const a = createDevice(remote, 'a', { now: 200_000 });
    const b = createDevice(remote, 'b', { now: 200_000 });
    await setupDevice(a);
    await setupDevice(b);

    const shared = await addStrategy(a, 'Deletable');
    await a.service.syncNow();
    await b.service.syncNow();

    a.setNow(201_000);
    await a.service.deleteStrategy(shared.id);
    await a.service.syncNow();
    expect(remote.data[strategyRecordKey(shared.id)]).toMatchObject({ v: null });

    b.setNow(202_000);
    const bCopy = defined((await b.service.getState()).strategies.find((item) => item.id === shared.id));
    await b.service.saveStrategy({ ...bCopy, name: 'Edited after delete' });
    await b.service.syncNow();
    await a.service.syncNow();
    expect((await a.service.getState()).strategies.find((item) => item.id === shared.id)?.name).toBe(
      'Edited after delete',
    );

    b.setNow(204_000);
    await b.service.deleteStrategy(shared.id);
    await b.service.syncNow();
    a.setNow(203_000);
    const aCopy = defined((await a.service.getState()).strategies.find((item) => item.id === shared.id));
    await a.service.saveStrategy({ ...aCopy, name: 'Stale edit' });
    await a.service.syncNow();
    await b.service.syncNow();

    expect((await a.service.getState()).strategies.find((item) => item.id === shared.id)).toBeUndefined();
    expect((await b.service.getState()).strategies.find((item) => item.id === shared.id)).toBeUndefined();
    expect(remote.data[strategyRecordKey(shared.id)]).toMatchObject({ v: null });

    await a.service.syncNow();
    expect((await a.service.getState()).strategies.find((item) => item.id === shared.id)).toBeUndefined();
  });

  it('keeps edits made while sync is disabled and merges them on re-enable without changing remote while off', async () => {
    const remote = new MemoryStorage();
    const a = createDevice(remote, 'a', { now: 300_000 });
    const b = createDevice(remote, 'b', { now: 300_000 });
    await setupDevice(a);
    await setupDevice(b);
    await a.service.syncNow();
    await b.service.syncNow();

    const beforeDisable = JSON.stringify(remote.data);
    const disabled = await a.service.disableConfigSync();
    expect(disabled.enabled).toBe(false);
    expect(disabled.state).toBe('disabled');

    a.setNow(301_000);
    await a.service.updateSettings({ idleThresholdMinutes: 55 });
    await a.service.syncNow();
    expect(JSON.stringify(remote.data)).toBe(beforeDisable);

    b.setNow(302_000);
    await b.service.updateSettings({ lockDelayMinutes: 9 });
    await b.service.syncNow();

    a.setNow(303_000);
    const enabled = await a.service.enableConfigSync();
    expect(enabled.state).toBe('synced');
    await b.service.syncNow();
    await a.service.syncNow();

    for (const device of [a, b]) {
      const state = await device.service.getState();
      expect(state.settings.idleThresholdMinutes).toBe(55);
      expect(state.settings.lockDelayMinutes).toBe(9);
    }
  });

  it('keeps real edit time for same-field edits made while sync is disabled', async () => {
    const remote = new MemoryStorage();
    const a = createDevice(remote, 'a', { now: 300_000 });
    const b = createDevice(remote, 'b', { now: 300_000 });
    await setupDevice(a);
    await setupDevice(b);
    await a.service.syncNow();
    await b.service.syncNow();

    await a.service.disableConfigSync();
    a.setNow(301_000);
    await a.service.updateSettings({ idleThresholdMinutes: 55 });

    b.setNow(302_000);
    await b.service.updateSettings({ idleThresholdMinutes: 66 });
    await b.service.syncNow();

    a.setNow(303_000);
    await a.service.enableConfigSync();
    await b.service.syncNow();
    await a.service.syncNow();

    expect((await a.service.getState()).settings.idleThresholdMinutes).toBe(66);
    expect((await b.service.getState()).settings.idleThresholdMinutes).toBe(66);
  });

  it('does not overwrite pending cloud settings when only meta has propagated', async () => {
    const remote = new MemoryStorage();
    remote.data[SYNC_META_KEY] = { v: 1 };
    const b = createDevice(remote, 'b', { now: 1_500_000 });
    const status = await setupDevice(b);
    expect(status.state).toBe('synced');
    expect(tdsKeys(remote)).toEqual([SYNC_META_KEY]);

    remote.data[settingRecordKey('idleThresholdMinutes')] = settingRecord([100, 0, 'a'], 30);
    await b.service.syncNow();
    expect((await b.service.getState()).settings.idleThresholdMinutes).toBe(30);
    expect((remote.data[settingRecordKey('idleThresholdMinutes')] as { v: unknown }).v).toBe(30);
  });

  it('serializes user edits with an in-flight sync merge', async () => {
    const base = new MemoryStorage();
    let blockGet = false;
    const gate: { release: (() => void) | null } = { release: null };
    let entered: (() => void) | null = null;
    const enteredPromise = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const remoteA: StorageArea = {
      get: async (keys) => {
        if (blockGet) {
          entered?.();
          await new Promise<void>((resolve) => {
            gate.release = resolve;
          });
        }
        return base.get(keys);
      },
      set: (items) => base.set(items),
      remove: (keys) => base.remove(keys),
      clear: () => base.clear(),
    };
    const a = createDevice(remoteA, 'a', { now: 400_000 });
    const b = createDevice(base, 'b', { now: 400_000 });
    await setupDevice(a);
    await setupDevice(b);

    b.setNow(401_000);
    await b.service.updateSettings({ idleThresholdMinutes: 60 });
    await b.service.syncNow();

    blockGet = true;
    const syncPromise = a.service.syncNow();
    await Promise.race([
      enteredPromise,
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('sync did not read remote')), 1_000);
      }),
    ]);
    const updatePromise = a.service.updateSettings({ lockDelayMinutes: 7 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    blockGet = false;
    gate.release?.();
    await Promise.all([syncPromise, updatePromise]);
    await a.service.syncNow();
    await b.service.syncNow();

    const stateA = await a.service.getState();
    const stateB = await b.service.getState();
    expect(stateA.settings.idleThresholdMinutes).toBe(60);
    expect(stateA.settings.lockDelayMinutes).toBe(7);
    expect(stateB.settings.idleThresholdMinutes).toBe(60);
    expect(stateB.settings.lockDelayMinutes).toBe(7);
  });

  it('commits merged baseline before runtime side effects so a runtime failure does not publish stale edits', async () => {
    const remote = new MemoryStorage();
    const a = createDevice(remote, 'a', { now: 500_000 });
    const b = createDevice(remote, 'b', { now: 500_000 });
    await setupDevice(a);
    await setupDevice(b);

    b.setNow(501_000);
    await b.service.updateSettings({ idleThresholdMinutes: 60 });
    await b.service.syncNow();

    let failRuntime = true;
    const setIdle = a.browser.setIdleDetectionInterval.bind(a.browser);
    a.browser.setIdleDetectionInterval = (seconds: number) => {
      if (failRuntime) {
        failRuntime = false;
        throw new Error('runtime failure');
      }
      setIdle(seconds);
    };
    a.setNow(502_000);
    expect(a.browser.detectionInterval).not.toBe(3600);
    const failed = await a.service.syncNow();
    expect(failed.state).toBe('error');
    expect((await a.service.getState()).settings.idleThresholdMinutes).toBe(60);
    expect(a.browser.detectionInterval).not.toBe(3600);

    const retried = await a.service.syncNow();
    expect(retried.state).toBe('synced');
    expect(a.browser.detectionInterval).toBe(3600);

    b.setNow(503_000);
    await b.service.updateSettings({ idleThresholdMinutes: 70 });
    await b.service.syncNow();

    a.setNow(504_000);
    await a.service.syncNow();
    await b.service.syncNow();
    expect((await a.service.getState()).settings.idleThresholdMinutes).toBe(70);
    expect((await b.service.getState()).settings.idleThresholdMinutes).toBe(70);
    expect(a.browser.detectionInterval).toBe(4200);
  });

  it('pauses on unsupported versions, incomplete remote and invalid records without writing', async () => {
    const cases: Array<{ name: string; setup: (remote: MemoryStorage) => void; error: string }> = [
      {
        name: 'newer schema',
        setup: (remote) => {
          remote.data[SYNC_META_KEY] = { v: 2 };
        },
        error: 'UNSUPPORTED_VERSION',
      },
      {
        name: 'missing meta',
        setup: (remote) => {
          remote.data[settingRecordKey('theme')] = settingRecord([1, 0, 'x'], 'dark');
        },
        error: 'INCOMPLETE',
      },
      {
        name: 'invalid setting value',
        setup: (remote) => {
          remote.data[SYNC_META_KEY] = { v: 1 };
          remote.data[settingRecordKey('theme')] = settingRecord([1, 0, 'x'], 'sepia');
        },
        error: 'INVALID_DATA',
      },
      {
        name: 'malformed record',
        setup: (remote) => {
          remote.data[SYNC_META_KEY] = { v: 1 };
          remote.data[settingRecordKey('theme')] = { c: [1, 0, 'x'] };
        },
        error: 'INVALID_DATA',
      },
      {
        name: 'malformed strategy shape',
        setup: (remote) => {
          remote.data[SYNC_META_KEY] = { v: 1 };
          remote.data[strategyRecordKey('bad')] = settingRecord(
            [1, 0, 'x'],
            strategyRecordValue('bad', { type: 'all', id: 'root' }),
          );
        },
        error: 'INVALID_DATA',
      },
      {
        name: 'unknown strategy node type',
        setup: (remote) => {
          remote.data[SYNC_META_KEY] = { v: 1 };
          remote.data[strategyRecordKey('bad')] = settingRecord(
            [1, 0, 'x'],
            strategyRecordValue('bad', { type: 'evil', id: 'root' }),
          );
        },
        error: 'INVALID_DATA',
      },
      {
        name: 'custom strategy colliding with a built-in id',
        setup: (remote) => {
          remote.data[SYNC_META_KEY] = { v: 1 };
          remote.data[strategyRecordKey('preset:standard')] = settingRecord(
            [1, 0, 'x'],
            strategyRecordValue('preset:standard', conditionExpression()),
          );
        },
        error: 'INVALID_DATA',
      },
      {
        name: 'prototype-problematic strategy id',
        setup: (remote) => {
          remote.data[SYNC_META_KEY] = { v: 1 };
          remote.data[strategyRecordKey('__proto__')] = settingRecord(
            [1, 0, 'x'],
            strategyRecordValue('__proto__', conditionExpression()),
          );
        },
        error: 'INVALID_DATA',
      },
      {
        name: 'object prototype property strategy id',
        setup: (remote) => {
          remote.data[SYNC_META_KEY] = { v: 1 };
          remote.data[strategyRecordKey('toString')] = settingRecord(
            [1, 0, 'x'],
            strategyRecordValue('toString', conditionExpression()),
          );
        },
        error: 'INVALID_DATA',
      },
    ];

    for (const item of cases) {
      const remote = new MemoryStorage();
      item.setup(remote);
      const before = JSON.stringify(remote.data);
      const a = createDevice(remote, 'a');
      const status = await setupDevice(a);
      expect(status.state, item.name).toBe('error');
      expect(status.error, item.name).toBe(item.error);
      expect(a.browser.alarms.has(ALARM_SYNC), item.name).toBe(false);
      expect(JSON.stringify(remote.data), item.name).toBe(before);
    }
  });

  it('refuses oversized writes, syncs compressible rules, and keeps local config intact', async () => {
    const remote = new MemoryStorage();
    const a = createDevice(remote, 'a', { now: 400_000 });
    await setupDevice(a);

    const hugeExpression: Expr = {
      type: 'all',
      id: 'huge-root',
      children: [0, 1].map((group) => ({
        type: 'all' as const,
        id: `huge-group-${group}`,
        children: Array.from({ length: 12 }, (_, offset) => {
          const index = group * 12 + offset;
          return {
            type: 'condition' as const,
            id: `huge-${index}`,
            fact: 'url' as const,
            op: 'contains' as const,
            value: randomText(512, index + 1),
          };
        }),
      })),
    };
    const huge = await addStrategy(a, 'Huge rule', { expression: hugeExpression });
    const failed = await a.service.syncNow();
    expect(failed.state).toBe('error');
    expect(failed.error).toBe('ITEM_TOO_LARGE');
    expect(remote.data[strategyRecordKey(huge.id)]).toBeUndefined();
    expect((await a.service.getState()).strategies.find((item) => item.id === huge.id)).toBeDefined();

    await a.service.deleteStrategy(huge.id);
    await a.service.syncNow();

    const compressibleExpression: Expr = {
      type: 'all',
      id: 'pattern-root',
      children: [0, 1].map((group) => ({
        type: 'all' as const,
        id: `pattern-group-${group}`,
        children: Array.from({ length: 20 }, (_, offset) => {
          const index = group * 20 + offset;
          return {
            type: 'condition' as const,
            id: `pattern-${index}`,
            fact: 'url' as const,
            op: 'contains' as const,
            value: `https://example.com/${index}/${'a'.repeat(200)}`,
          };
        }),
      })),
    };
    const compressible = await addStrategy(a, 'Compressible rule', { expression: compressibleExpression });
    const ok = await a.service.syncNow();
    expect(ok.state).toBe('synced');
    const stored = remote.data[strategyRecordKey(compressible.id)] as Record<string, unknown>;
    expect(typeof stored.z).toBe('string');
  });

  it('stops before writing when the total quota is full', async () => {
    const remote = new MemoryStorage();
    for (let index = 0; index < 26; index += 1) remote.data[`filler-${index}`] = 'x'.repeat(4_000);
    const a = createDevice(remote, 'a');
    const status = await setupDevice(a);
    expect(status.error).toBe('TOO_LARGE');
    expect(tdsKeys(remote)).toHaveLength(0);
    expect((await a.service.getState()).settings.idleThresholdMinutes).toBe(15);
  });

  it('retries rate-limited writes with an alarm and clears it on success', async () => {
    const base = new MemoryStorage();
    let failOnce = true;
    const remote: StorageArea = {
      get: (keys) => base.get(keys),
      remove: (keys) => base.remove(keys),
      clear: () => base.clear(),
      set: async (items) => {
        if (failOnce) {
          failOnce = false;
          throw new Error('MAX_WRITE_OPERATIONS_PER_MINUTE quota exceeded');
        }
        await base.set(items);
      },
    };
    const a = createDevice(remote, 'a');
    const failed = await setupDevice(a);
    expect(failed.state).toBe('error');
    expect(failed.error).toBe('RATE_LIMITED');
    expect(a.browser.alarms.has(ALARM_SYNC)).toBe(true);

    const retried = await a.service.syncNow();
    expect(retried.state).toBe('synced');
    expect(a.browser.alarms.has(ALARM_SYNC)).toBe(false);
    expect(base.data[SYNC_META_KEY]).toEqual({ v: 1 });
  });

  it('defers unresolved remote references until records arrive or are tombstoned', async () => {
    const remote = new MemoryStorage();
    remote.data[SYNC_META_KEY] = { v: 1 };
    remote.data[settingRecordKey('activeStrategyId')] = settingRecord([900, 0, 'other'], 'ghost');
    remote.data[settingRecordKey('quickStrategyIds')] = settingRecord([900, 0, 'other'], ['ghost']);
    const a = createDevice(remote, 'a');
    const deferred = await setupDevice(a);
    expect(deferred.state).toBe('synced');
    expect((await a.service.getState()).settings.activeStrategyId).toBe('preset:standard');
    expect(remote.data[settingRecordKey('activeStrategyId')]).toEqual(settingRecord([900, 0, 'other'], 'ghost'));

    const ghost: Strategy = {
      id: 'ghost',
      name: 'Ghost',
      builtin: false,
      expression: conditionExpression(),
      createdAt: 1,
      updatedAt: 1,
      lastPreviewHash: null,
      lastPreviewAt: null,
    };
    remote.data[strategyRecordKey('ghost')] = await encodeSyncRecord([850, 0, 'other'], ghost);
    await a.service.syncNow();
    expect((await a.service.getState()).settings.activeStrategyId).toBe('ghost');
    expect((await a.service.getState()).settings.quickStrategyIds).toEqual(['ghost']);
  });

  it('keeps local edits to deferred fields pending until the remote reference resolves', async () => {
    const remote = new MemoryStorage();
    remote.data[SYNC_META_KEY] = { v: 1 };
    remote.data[settingRecordKey('activeStrategyId')] = settingRecord([900, 0, 'other'], 'ghost');
    remote.data[settingRecordKey('quickStrategyIds')] = settingRecord([900, 0, 'other'], ['ghost']);
    const a = createDevice(remote, 'a', { now: 1_200_000 });
    await setupDevice(a);
    const custom = await addStrategy(a, 'Local', { activate: true });
    await a.service.setQuickStrategies([custom.id]);

    const deferred = await a.service.syncNow();
    expect(deferred.state).toBe('pending');
    expect((await a.service.getState()).settings.activeStrategyId).toBe(custom.id);
    expect(remote.data[settingRecordKey('activeStrategyId')]).toEqual(settingRecord([900, 0, 'other'], 'ghost'));
    expect(remote.data[settingRecordKey('quickStrategyIds')]).toEqual(settingRecord([900, 0, 'other'], ['ghost']));

    const ghost: Strategy = {
      id: 'ghost',
      name: 'Ghost',
      builtin: false,
      expression: conditionExpression(),
      createdAt: 1,
      updatedAt: 1,
      lastPreviewHash: null,
      lastPreviewAt: null,
    };
    remote.data[strategyRecordKey('ghost')] = await encodeSyncRecord([1_000, 0, 'other'], ghost);
    const resolved = await a.service.syncNow();
    expect(resolved.state).toBe('synced');
    expect((remote.data[settingRecordKey('activeStrategyId')] as { v: unknown }).v).toBe(custom.id);
    expect((remote.data[settingRecordKey('quickStrategyIds')] as { v: unknown }).v).toEqual([custom.id]);
  });

  it('repairs a deferred reference once a remote tombstone proves the strategy is gone', async () => {
    const remote = new MemoryStorage();
    remote.data[SYNC_META_KEY] = { v: 1 };
    remote.data[settingRecordKey('activeStrategyId')] = settingRecord([900, 0, 'other'], 'ghost');
    remote.data[strategyRecordKey('ghost')] = await encodeSyncRecord([950, 0, 'other'], null);
    const a = createDevice(remote, 'a');
    await setupDevice(a);
    expect((await a.service.getState()).settings.activeStrategyId).toBe('preset:standard');
    const written = remote.data[settingRecordKey('activeStrategyId')] as { c: Clock; v: string };
    expect(written.v).toBe('preset:standard');
    expect(written.c[0]).toBe(1_000_000);
  });

  it('accepts structurally valid strategies using facts unsupported by this browser', async () => {
    const remote = new MemoryStorage();
    const a = createDevice(remote, 'a');
    await setupDevice(a);
    const strategy = await addStrategy(a, 'Frozen rule', {
      expression: { type: 'condition', id: 'frozen-node', fact: 'frozen', op: 'is', value: true },
      activate: true,
    });
    await a.service.syncNow();

    const b = createDevice(remote, 'b', { userAgent: CHROME_120 });
    const status = await setupDevice(b);
    expect(status.state).toBe('synced');
    const state = await b.service.getState();
    expect(state.strategies.find((item) => item.id === strategy.id)).toBeDefined();
    expect(state.warnings.join('')).toContain('frozen');
  });

  it('quarantines corrupt local state and rebases on enabling without overwriting remote settings', async () => {
    const remote = new MemoryStorage();
    const b = createDevice(remote, 'b', { now: 500_000 });
    await setupDevice(b);
    await b.service.updateSettings({ idleThresholdMinutes: 33, theme: 'dark' });
    await b.service.syncNow();

    const a = createDevice(remote, 'a', { now: 510_000 });
    a.browser.storageLocal.data[STORAGE_KEYS.syncState] = { version: 1, enabled: 'broken' };
    await a.service.bootstrap();
    await a.service.updateSettings({ idleThresholdMinutes: 50 });
    const localStrategy = await addStrategy(a, 'Local-only');

    const broken = await a.service.getSyncStatus();
    expect(broken.state).toBe('error');
    expect(broken.error).toBe('LOCAL_CORRUPT');
    expect(broken.enabled).toBe(false);
    const stateA = await a.service.getState();
    expect(stateA.settings.idleThresholdMinutes).toBe(50);
    expect(stateA.strategies.find((item) => item.id === localStrategy.id)).toBeDefined();
    expect(Object.keys(a.browser.storageLocal.data).some((key) => key.startsWith(STORAGE_KEYS.chaosPrefix))).toBe(true);

    const recovered = await a.service.enableConfigSync();
    expect(recovered.state).toBe('synced');
    await b.service.syncNow();

    const afterA = await a.service.getState();
    const afterB = await b.service.getState();
    expect(afterA.settings.idleThresholdMinutes).toBe(33);
    expect(afterA.settings.theme).toBe('dark');
    expect(afterB.settings.idleThresholdMinutes).toBe(33);
    expect(afterB.settings.theme).toBe('dark');
    expect(afterA.strategies.find((item) => item.id === localStrategy.id)).toBeDefined();
    expect(afterB.strategies.find((item) => item.id === localStrategy.id)).toBeDefined();
  });

  it('resets only the sync namespace on explicit recovery, keeping unrelated keys', async () => {
    const remote = new MemoryStorage();
    remote.data[SYNC_META_KEY] = { v: 1 };
    remote.data[settingRecordKey('theme')] = settingRecord([1, 0, 'other'], 'sepia');
    remote.data.unrelated = 'keep-me';
    const a = createDevice(remote, 'a');
    const broken = await setupDevice(a);
    expect(broken.error).toBe('INVALID_DATA');

    const reset = await a.service.resetConfigSync();
    expect(reset.state).toBe('synced');
    expect(remote.data.unrelated).toBe('keep-me');
    expect(remote.data[SYNC_META_KEY]).toEqual({ v: 1 });
    expect(remote.data[settingRecordKey('theme')]).toMatchObject({ v: 'system' });
    expect(tdsKeys(remote)).toContain(settingRecordKey('idleThresholdMinutes'));
    expect((await a.service.getState()).settings.theme).toBe('system');
  });

  it('prunes tombstones older than 90 days', async () => {
    const remote = new MemoryStorage();
    const a = createDevice(remote, 'a', { now: 600_000 });
    await setupDevice(a);
    const strategy = await addStrategy(a, 'Soon gone');
    await a.service.syncNow();
    await a.service.deleteStrategy(strategy.id);
    await a.service.syncNow();
    expect(remote.data[strategyRecordKey(strategy.id)]).toBeDefined();

    a.setNow(600_000 + SYNC_TOMBSTONE_TTL_MS + 1);
    await a.service.syncNow();
    expect(remote.data[strategyRecordKey(strategy.id)]).toBeUndefined();
  });

  it('records edits made while the service worker was stopped during bootstrap', async () => {
    const remote = new MemoryStorage();
    const a = createDevice(remote, 'a', { now: 700_000 });
    await setupDevice(a);

    const storedSettings = a.browser.storageLocal.data[STORAGE_KEYS.settings] as typeof DEFAULT_SETTINGS;
    await a.browser.storageLocal.set({
      [STORAGE_KEYS.settings]: { ...storedSettings, idleThresholdMinutes: 77 },
    });

    let counter = 0;
    const restarted = new TabDormancyService({
      browser: a.browser,
      repo: new Repo(a.browser.storageLocal, a.browser.storageSession, () => 800_000),
      now: () => 800_000,
      id: () => `a-restart-${counter++}`,
      userAgent: () => CHROME_132,
    });
    await restarted.bootstrap();
    await new Promise((resolve) => setTimeout(resolve, 40));
    const record = remote.data[settingRecordKey('idleThresholdMinutes')] as { v: number };
    expect(record.v).toBe(77);
  });
});
