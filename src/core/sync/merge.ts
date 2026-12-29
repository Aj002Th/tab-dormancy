import { LIMITS } from '../../shared/constants';
import type {
  Clock,
  ClockState,
  Settings,
  Strategy,
  SyncClocks,
  SyncRemoteSnapshot,
  SyncSettingField,
} from '../../shared/types';
import { compareClock, observeClock, tickClock } from './clock';
import { SYNC_SETTING_FIELDS } from './model';

export type MergeSyncInput = {
  settings: Settings;
  strategies: Strategy[];
  clocks: SyncClocks;
  hlc: ClockState;
  remote: SyncRemoteSnapshot;
  remoteInitialized?: boolean;
  builtinIds: string[];
  deviceId: string;
  now: number;
};

export type MergeSyncOutput = {
  settings: Settings;
  strategies: Strategy[];
  clocks: SyncClocks;
  hlc: ClockState;
  deferredFields: SyncSettingField[];
};

export function mergeSyncConfig(input: MergeSyncInput): MergeSyncOutput {
  let hlc = { ...input.hlc };
  for (const record of Object.values(input.remote.settings)) hlc = observeClock(hlc, record.clock);
  for (const record of Object.values(input.remote.strategies)) hlc = observeClock(hlc, record.clock);

  const nextSettings = structuredClone(input.settings);
  const nextClocks: SyncClocks = {
    settings: { ...input.clocks.settings },
    strategies: { ...input.clocks.strategies },
  };
  const tick = (): Clock => {
    const next = tickClock(hlc, input.now, input.deviceId);
    hlc = next.state;
    return next.clock;
  };

  const fieldValue = (field: SyncSettingField): unknown => (nextSettings as unknown as Record<string, unknown>)[field];
  const allowMissingTick = !input.remoteInitialized;

  const mergeField = (field: SyncSettingField, tickMissing = allowMissingTick): void => {
    const remoteRecord = input.remote.settings[field];
    const localClock = nextClocks.settings[field];
    if (!remoteRecord) {
      if (!localClock && tickMissing) nextClocks.settings[field] = tick();
      return;
    }
    if (!localClock) {
      (nextSettings as unknown as Record<string, unknown>)[field] = structuredClone(remoteRecord.value);
      nextClocks.settings[field] = remoteRecord.clock;
      return;
    }
    const order = compareClock(localClock, remoteRecord.clock);
    if (order > 0) return;
    if (order < 0) {
      (nextSettings as unknown as Record<string, unknown>)[field] = structuredClone(remoteRecord.value);
      nextClocks.settings[field] = remoteRecord.clock;
      return;
    }
    const localValue = JSON.stringify(fieldValue(field) ?? null);
    const remoteValue = JSON.stringify(remoteRecord.value ?? null);
    if (localValue < remoteValue) {
      (nextSettings as unknown as Record<string, unknown>)[field] = structuredClone(remoteRecord.value);
      nextClocks.settings[field] = remoteRecord.clock;
    }
  };

  for (const field of SYNC_SETTING_FIELDS) {
    if (field === 'activeStrategyId' || field === 'quickStrategyIds') continue;
    mergeField(field);
  }

  const localStrategies = new Map(input.strategies.map((strategy) => [strategy.id, strategy]));
  const allStrategyIds = new Set<string>([
    ...input.strategies.map((strategy) => strategy.id),
    ...Object.keys(nextClocks.strategies),
    ...Object.keys(input.remote.strategies),
  ]);
  const decided = new Map<string, Strategy | null>();
  const liveIds = new Set<string>();

  for (const id of allStrategyIds) {
    const local = localStrategies.get(id) ?? null;
    const localClock = nextClocks.strategies[id];
    const remoteRecord = input.remote.strategies[id];
    let selected: Strategy | null;
    let selectedClock: Clock;

    if (!localClock) {
      if (local && remoteRecord) {
        selected = remoteRecord.value;
        selectedClock = remoteRecord.clock;
      } else if (local) {
        selected = local;
        selectedClock = tick();
      } else if (remoteRecord) {
        selected = remoteRecord.value;
        selectedClock = remoteRecord.clock;
      } else {
        continue;
      }
    } else if (!remoteRecord) {
      selected = local;
      selectedClock = localClock;
    } else {
      const order = compareClock(localClock, remoteRecord.clock);
      if (order > 0) {
        selected = local;
        selectedClock = localClock;
      } else if (order < 0) {
        selected = remoteRecord.value;
        selectedClock = remoteRecord.clock;
      } else {
        const localJson = JSON.stringify(local ?? null);
        const remoteJson = JSON.stringify(remoteRecord.value ?? null);
        if (localJson >= remoteJson) {
          selected = local;
          selectedClock = localClock;
        } else {
          selected = remoteRecord.value;
          selectedClock = remoteRecord.clock;
        }
      }
    }

    nextClocks.strategies[id] = selectedClock;
    decided.set(id, selected ? structuredClone(selected) : null);
    if (selected) liveIds.add(id);
  }

  const mergedStrategies: Strategy[] = [];
  for (const local of input.strategies) {
    const selected = decided.get(local.id);
    if (selected) mergedStrategies.push(selected);
  }
  const extraIds = [...liveIds].filter((id) => !localStrategies.has(id));
  extraIds.sort((a, b) => {
    const first = decided.get(a);
    const second = decided.get(b);
    const byCreatedAt = (first?.createdAt ?? 0) - (second?.createdAt ?? 0);
    if (byCreatedAt !== 0) return byCreatedAt;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  for (const id of extraIds) {
    const selected = decided.get(id);
    if (selected) mergedStrategies.push(selected);
  }

  const resolvedIds = new Set<string>([...input.builtinIds, ...liveIds, ...Object.keys(nextClocks.strategies)]);
  const deferredFields: SyncSettingField[] = [];

  const activeRemote = input.remote.settings.activeStrategyId;
  if (typeof activeRemote?.value === 'string' && !resolvedIds.has(activeRemote.value)) {
    deferredFields.push('activeStrategyId');
  } else {
    mergeField('activeStrategyId', allowMissingTick || Boolean(activeRemote));
    const validActive = new Set<string>([...input.builtinIds, ...liveIds]);
    if (!validActive.has(nextSettings.activeStrategyId)) {
      const fallback =
        (input.builtinIds.includes('preset:standard') ? 'preset:standard' : undefined) ??
        input.builtinIds[0] ??
        mergedStrategies[0]?.id;
      if (fallback) {
        nextSettings.activeStrategyId = fallback;
        nextClocks.settings.activeStrategyId = tick();
      }
    }
  }

  const quickRemote = input.remote.settings.quickStrategyIds;
  if (
    Array.isArray(quickRemote?.value) &&
    quickRemote.value.some((id) => typeof id !== 'string' || !resolvedIds.has(id))
  ) {
    deferredFields.push('quickStrategyIds');
  } else {
    mergeField('quickStrategyIds', allowMissingTick || Boolean(quickRemote));
    const rawQuick = Array.isArray(nextSettings.quickStrategyIds) ? nextSettings.quickStrategyIds : [];
    const validQuick = new Set<string>([...input.builtinIds, ...liveIds]);
    const filtered = [...new Set(rawQuick)]
      .filter((id): id is string => typeof id === 'string' && validQuick.has(id))
      .slice(0, LIMITS.maxQuickStrategies);
    if (JSON.stringify(rawQuick) !== JSON.stringify(filtered)) {
      nextSettings.quickStrategyIds = filtered;
      nextClocks.settings.quickStrategyIds = tick();
    }
  }

  return {
    settings: nextSettings,
    strategies: mergedStrategies,
    clocks: nextClocks,
    hlc,
    deferredFields,
  };
}
