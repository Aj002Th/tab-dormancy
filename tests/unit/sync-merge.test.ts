import { describe, expect, it } from 'vitest';
import { mergeSyncConfig } from '../../src/core/sync/merge';
import { DEFAULT_SETTINGS } from '../../src/shared/constants';
import type { Clock, ClockState, Settings, Strategy, SyncClocks, SyncRemoteSnapshot } from '../../src/shared/types';

const BUILTINS = ['preset:mild', 'preset:standard', 'preset:aggressive'];
const clock = (millis: number, counter: number, deviceId: string): Clock => [millis, counter, deviceId];
const emptyHlc = (): ClockState => ({ millis: 0, counter: 0 });
const settings = (patch: Partial<Settings> = {}): Settings => ({
  ...DEFAULT_SETTINGS,
  protectedPatterns: [...DEFAULT_SETTINGS.protectedPatterns],
  ...patch,
});
const strategy = (id: string, patch: Partial<Strategy> = {}): Strategy => ({
  id,
  name: id,
  builtin: false,
  expression: { type: 'condition', id: `${id}-node`, fact: 'pinned', op: 'is', value: true },
  createdAt: 10,
  updatedAt: 20,
  lastPreviewHash: null,
  lastPreviewAt: null,
  ...patch,
});
const clocks = (patch: Partial<SyncClocks> = {}): SyncClocks => ({
  settings: {},
  strategies: {},
  ...patch,
});
const remote = (patch: Partial<SyncRemoteSnapshot> = {}): SyncRemoteSnapshot => ({
  settings: {},
  strategies: {},
  ...patch,
});
const baseInput = () => ({
  settings: settings(),
  strategies: [] as Strategy[],
  clocks: clocks(),
  hlc: emptyHlc(),
  remote: remote(),
  builtinIds: [...BUILTINS],
  deviceId: 'me',
  now: 1_000,
});

describe('sync merge', () => {
  it('applies remote fields while keeping different locally changed fields', () => {
    const result = mergeSyncConfig({
      ...baseInput(),
      settings: settings({ idleThresholdMinutes: 30 }),
      clocks: clocks({ settings: { idleThresholdMinutes: clock(400, 0, 'me') } }),
      remote: remote({ settings: { theme: { clock: clock(500, 0, 'other'), value: 'dark' } } }),
    });
    expect(result.settings.idleThresholdMinutes).toBe(30);
    expect(result.settings.theme).toBe('dark');
    expect(result.clocks.settings.idleThresholdMinutes).toEqual(clock(400, 0, 'me'));
    expect(result.clocks.settings.theme).toEqual(clock(500, 0, 'other'));
  });

  it('uses the later clock for the same field', () => {
    const remoteNewer = mergeSyncConfig({
      ...baseInput(),
      settings: settings({ idleThresholdMinutes: 30 }),
      clocks: clocks({ settings: { idleThresholdMinutes: clock(400, 0, 'me') } }),
      remote: remote({
        settings: { idleThresholdMinutes: { clock: clock(500, 0, 'other'), value: 45 } },
      }),
    });
    expect(remoteNewer.settings.idleThresholdMinutes).toBe(45);
    expect(remoteNewer.clocks.settings.idleThresholdMinutes).toEqual(clock(500, 0, 'other'));

    const localNewer = mergeSyncConfig({
      ...baseInput(),
      settings: settings({ idleThresholdMinutes: 30 }),
      clocks: clocks({ settings: { idleThresholdMinutes: clock(500, 0, 'me') } }),
      remote: remote({
        settings: { idleThresholdMinutes: { clock: clock(400, 0, 'other'), value: 45 } },
      }),
    });
    expect(localNewer.settings.idleThresholdMinutes).toBe(30);
    expect(localNewer.clocks.settings.idleThresholdMinutes).toEqual(clock(500, 0, 'me'));
  });

  it('does not stamp or publish default fields when an initialized remote has missing records', () => {
    const result = mergeSyncConfig({
      ...baseInput(),
      remoteInitialized: true,
    });
    expect(result.clocks.settings).toEqual({});
    expect(result.hlc).toEqual({ millis: 0, counter: 0 });
    expect(result.deferredFields).toEqual([]);
    expect(result.settings).toEqual(settings());
  });

  it('adopts remote values when local has no clock and ticks new local values absent remotely', () => {
    const result = mergeSyncConfig({
      ...baseInput(),
      settings: settings({ idleThresholdMinutes: 30 }),
      strategies: [strategy('local-no-clock')],
      remote: remote({ settings: { theme: { clock: clock(500, 0, 'other'), value: 'dark' } } }),
    });
    expect(result.settings.theme).toBe('dark');
    expect(result.clocks.settings.idleThresholdMinutes?.[0]).toBe(1_000);
    expect(result.clocks.settings.idleThresholdMinutes?.[2]).toBe('me');
    expect(result.clocks.settings.activeStrategyId?.[0]).toBe(1_000);
    expect(result.clocks.settings.theme).toEqual(clock(500, 0, 'other'));
    expect(result.strategies.map((item) => item.id)).toEqual(['local-no-clock']);
    expect(result.clocks.strategies['local-no-clock']?.[0]).toBe(1_000);
    expect(result.clocks.strategies['local-no-clock']?.[2]).toBe('me');
  });

  it('merges strategies by id, preserves local order and appends remote-only strategies by age', () => {
    const result = mergeSyncConfig({
      ...baseInput(),
      strategies: [strategy('a', { updatedAt: 10 }), strategy('b', { updatedAt: 10 })],
      clocks: clocks({
        strategies: {
          a: clock(100, 0, 'me'),
          b: clock(100, 0, 'me'),
        },
      }),
      remote: remote({
        strategies: {
          a: { clock: clock(200, 0, 'other'), value: strategy('a', { name: 'remote-a', updatedAt: 20 }) },
          b: { clock: clock(100, 0, 'me'), value: strategy('b', { updatedAt: 10 }) },
          c: { clock: clock(300, 0, 'other'), value: strategy('c', { createdAt: 50 }) },
          d: { clock: clock(300, 0, 'other'), value: strategy('d', { createdAt: 5 }) },
        },
      }),
    });
    expect(result.strategies.map((item) => item.id)).toEqual(['a', 'b', 'd', 'c']);
    expect(result.strategies[0]?.name).toBe('remote-a');
    expect(result.clocks.strategies.a).toEqual(clock(200, 0, 'other'));
    expect(result.clocks.strategies.c).toEqual(clock(300, 0, 'other'));
  });

  it('uses LWW for the same strategy record', () => {
    const input = {
      ...baseInput(),
      strategies: [strategy('a', { name: 'local' })],
      clocks: clocks({ strategies: { a: clock(400, 0, 'me') } }),
      remote: remote({
        strategies: {
          a: { clock: clock(500, 0, 'other'), value: strategy('a', { name: 'remote' }) },
        },
      }),
    };
    expect(mergeSyncConfig(input).strategies[0]?.name).toBe('remote');
    expect(
      mergeSyncConfig({
        ...input,
        clocks: clocks({ strategies: { a: clock(600, 0, 'me') } }),
      }).strategies[0]?.name,
    ).toBe('local');
  });

  it('merges tombstones and local deletions by clock', () => {
    const tombstone = { clock: clock(500, 0, 'other'), value: null };

    const deletedByRemote = mergeSyncConfig({
      ...baseInput(),
      strategies: [strategy('a')],
      clocks: clocks({ strategies: { a: clock(400, 0, 'me') } }),
      remote: remote({ strategies: { a: tombstone } }),
    });
    expect(deletedByRemote.strategies).toEqual([]);
    expect(deletedByRemote.clocks.strategies.a).toEqual(clock(500, 0, 'other'));

    const keptByLocal = mergeSyncConfig({
      ...baseInput(),
      strategies: [strategy('a')],
      clocks: clocks({ strategies: { a: clock(600, 0, 'me') } }),
      remote: remote({ strategies: { a: tombstone } }),
    });
    expect(keptByLocal.strategies.map((item) => item.id)).toEqual(['a']);
    expect(keptByLocal.clocks.strategies.a).toEqual(clock(600, 0, 'me'));

    const deletedLocally = mergeSyncConfig({
      ...baseInput(),
      strategies: [],
      clocks: clocks({ strategies: { a: clock(800, 0, 'me') } }),
      remote: remote({
        strategies: { a: { clock: clock(700, 0, 'other'), value: strategy('a') } },
      }),
    });
    expect(deletedLocally.strategies).toEqual([]);
    expect(deletedLocally.clocks.strategies.a).toEqual(clock(800, 0, 'me'));
  });

  it('defers unresolved remote strategy references without ticking or repairing', () => {
    const result = mergeSyncConfig({
      ...baseInput(),
      settings: settings({ activeStrategyId: 'preset:standard', quickStrategyIds: ['preset:standard'] }),
      clocks: clocks({
        settings: { activeStrategyId: clock(100, 0, 'me'), quickStrategyIds: clock(100, 0, 'me') },
      }),
      remote: remote({
        settings: {
          activeStrategyId: { clock: clock(900, 0, 'other'), value: 'missing' },
          quickStrategyIds: { clock: clock(900, 0, 'other'), value: ['missing'] },
          theme: { clock: clock(900, 0, 'other'), value: 'dark' },
        },
      }),
    });
    expect(result.settings.activeStrategyId).toBe('preset:standard');
    expect(result.settings.quickStrategyIds).toEqual(['preset:standard']);
    expect(result.clocks.settings.activeStrategyId).toEqual(clock(100, 0, 'me'));
    expect(result.clocks.settings.quickStrategyIds).toEqual(clock(100, 0, 'me'));
    expect(result.settings.theme).toBe('dark');
    expect(result.deferredFields.sort()).toEqual(['activeStrategyId', 'quickStrategyIds']);
  });

  it('resolves deferred references once the strategy record arrives', () => {
    const result = mergeSyncConfig({
      ...baseInput(),
      settings: settings({ activeStrategyId: 'preset:standard', quickStrategyIds: [] }),
      remote: remote({
        settings: {
          activeStrategyId: { clock: clock(900, 0, 'other'), value: 'missing' },
          quickStrategyIds: { clock: clock(900, 0, 'other'), value: ['missing'] },
        },
        strategies: {
          missing: { clock: clock(850, 0, 'other'), value: strategy('missing') },
        },
      }),
    });
    expect(result.settings.activeStrategyId).toBe('missing');
    expect(result.settings.quickStrategyIds).toEqual(['missing']);
    expect(result.deferredFields).toEqual([]);
    expect(result.strategies.map((item) => item.id)).toEqual(['missing']);
  });

  it('repairs references when a remote tombstone proves the strategy is gone', () => {
    const result = mergeSyncConfig({
      ...baseInput(),
      settings: settings({ activeStrategyId: 'old', quickStrategyIds: ['old', 'preset:mild'] }),
      clocks: clocks({
        settings: { activeStrategyId: clock(100, 0, 'me'), quickStrategyIds: clock(100, 0, 'me') },
      }),
      remote: remote({
        settings: {
          activeStrategyId: { clock: clock(900, 0, 'other'), value: 'old' },
          quickStrategyIds: { clock: clock(900, 0, 'other'), value: ['old', 'preset:mild'] },
        },
        strategies: { old: { clock: clock(950, 0, 'other'), value: null } },
      }),
    });
    expect(result.settings.activeStrategyId).toBe('preset:standard');
    expect(result.settings.quickStrategyIds).toEqual(['preset:mild']);
    expect(result.deferredFields).toEqual([]);
    expect(result.clocks.settings.activeStrategyId?.[0]).toBe(1_000);
    expect(result.clocks.settings.quickStrategyIds?.[0]).toBe(1_000);
  });

  it('dedupes, filters and clamps quick ids after merge', () => {
    const result = mergeSyncConfig({
      ...baseInput(),
      settings: settings({
        activeStrategyId: 'gone',
        quickStrategyIds: ['preset:mild', 'gone', 'preset:mild'],
      }),
      strategies: [strategy('custom')],
      clocks: clocks({
        settings: { activeStrategyId: clock(100, 0, 'me'), quickStrategyIds: clock(100, 0, 'me') },
        strategies: { custom: clock(100, 0, 'me') },
      }),
    });
    expect(result.settings.activeStrategyId).toBe('preset:standard');
    expect(result.settings.quickStrategyIds).toEqual(['preset:mild']);
    expect(result.clocks.settings.activeStrategyId?.[0]).toBe(1_000);
    expect(result.clocks.settings.activeStrategyId?.[2]).toBe('me');
    expect(result.clocks.settings.activeStrategyId).not.toEqual(clock(100, 0, 'me'));
    expect(result.clocks.settings.quickStrategyIds?.[0]).toBe(1_000);
  });

  it('clamps quick ids to the maximum after filtering', () => {
    const ids = Array.from({ length: 10 }, (_, index) => `custom-${index}`);
    const result = mergeSyncConfig({
      ...baseInput(),
      settings: settings({ activeStrategyId: 'preset:standard', quickStrategyIds: ids }),
      strategies: ids.map((id) => strategy(id)),
      clocks: clocks({
        settings: { quickStrategyIds: clock(100, 0, 'me') },
        strategies: Object.fromEntries(ids.map((id) => [id, clock(100, 0, 'me')])),
      }),
    });
    expect(result.settings.quickStrategyIds).toEqual(ids.slice(0, 8));
  });

  it('breaks equal-clock ties deterministically by value content', () => {
    const tie = clock(500, 0, 'same-device');
    const a = mergeSyncConfig({
      ...baseInput(),
      settings: settings({ idleThresholdMinutes: 30 }),
      clocks: clocks({ settings: { idleThresholdMinutes: tie } }),
      remote: remote({
        settings: { idleThresholdMinutes: { clock: tie, value: 45 } },
      }),
    });
    const b = mergeSyncConfig({
      ...baseInput(),
      settings: settings({ idleThresholdMinutes: 45 }),
      clocks: clocks({ settings: { idleThresholdMinutes: tie } }),
      remote: remote({
        settings: { idleThresholdMinutes: { clock: tie, value: 30 } },
      }),
    });
    expect(a.settings.idleThresholdMinutes).toBe(45);
    expect(b.settings.idleThresholdMinutes).toBe(45);
  });

  it('does not mutate its inputs', () => {
    const input = {
      ...baseInput(),
      settings: settings({ idleThresholdMinutes: 30 }),
      strategies: [strategy('a')],
      clocks: clocks({ strategies: { a: clock(100, 0, 'me') } }),
      remote: remote({
        settings: { theme: { clock: clock(500, 0, 'other'), value: 'dark' } },
        strategies: { b: { clock: clock(300, 0, 'other'), value: strategy('b') } },
      }),
    };
    const snapshot = JSON.stringify(input);
    const result = mergeSyncConfig(input);
    result.settings.protectedPatterns.push('mutated');
    const first = result.strategies[0];
    if (first) first.name = 'changed';
    expect(JSON.stringify(input)).toBe(snapshot);
  });
});
