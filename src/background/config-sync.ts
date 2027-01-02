import { CONFIG_APP, CONFIG_VERSION, parseConfigBundle } from '../core/config';
import { compareClock, INITIAL_CLOCK_STATE, observeClock, tickClock } from '../core/sync/clock';
import { decodeSyncRecord, encodeSyncRecord } from '../core/sync/codec';
import { fingerprintStrategy } from '../core/sync/fingerprint';
import { mergeSyncConfig } from '../core/sync/merge';
import {
  isSyncSettingField,
  SYNC_KEY_PREFIX,
  SYNC_META_KEY,
  SYNC_QUOTA_BYTES,
  SYNC_SCHEMA_VERSION,
  SYNC_SETTING_FIELDS,
  SYNC_SETTING_PREFIX,
  SYNC_STRATEGY_PREFIX,
  SYNC_TOMBSTONE_TTL_MS,
  settingRecordKey,
  strategyRecordKey,
} from '../core/sync/model';
import { checkSyncQuota, totalSyncBytes } from '../core/sync/quota';
import type { Browser } from '../platform/browser';
import type { Repo } from '../platform/storage';
import { ALARM_SYNC, DEFAULT_SETTINGS } from '../shared/constants';
import type {
  Clock,
  LocalSyncState,
  Settings,
  Strategy,
  SyncErrorCode,
  SyncRemoteSnapshot,
  SyncSettingField,
  SyncStatus,
} from '../shared/types';

const SYNC_DEBOUNCE_MS = 300;
const SYNC_RETRY_ALARM_MINUTES = 1;

export type ConfigSyncDeps = {
  browser: Browser;
  repo: Repo;
  now: () => number;
  id: () => string;
  readConfig: () => Promise<{ settings: Settings; strategies: Strategy[] }>;
  writeConfig: (config: { settings: Settings; strategies: Strategy[] }) => Promise<void>;
  applyRuntime: (config: { settings: Settings; strategies: Strategy[] }) => Promise<void>;
};

type LocalConfig = {
  settings: Settings;
  strategies: Strategy[];
  custom: Strategy[];
  builtinIds: string[];
};

type ParsedRemote =
  | { kind: 'empty' }
  | { kind: 'ok'; snapshot: SyncRemoteSnapshot }
  | { kind: 'error'; code: SyncErrorCode };

const RESERVED_STRATEGY_IDS = new Set([...Object.getOwnPropertyNames(Object.prototype), 'prototype']);

const EMPTY_SNAPSHOT: SyncRemoteSnapshot = { settings: {}, strategies: {} };

function cloneSettings(settings: Settings): Settings {
  return {
    ...settings,
    quickStrategyIds: [...settings.quickStrategyIds],
    protectedPatterns: [...settings.protectedPatterns],
  };
}

function toLocalConfig(config: { settings: Settings; strategies: Strategy[] }): LocalConfig {
  return {
    settings: config.settings,
    strategies: config.strategies,
    custom: config.strategies.filter((strategy) => !strategy.builtin),
    builtinIds: config.strategies.filter((strategy) => strategy.builtin).map((strategy) => strategy.id),
  };
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => deepEqual(item, b[index]));
  }
  const first = a as Record<string, unknown>;
  const second = b as Record<string, unknown>;
  const firstKeys = Object.keys(first);
  const secondKeys = Object.keys(second);
  if (firstKeys.length !== secondKeys.length) return false;
  return firstKeys.every((key) => Object.hasOwn(second, key) && deepEqual(first[key], second[key]));
}

function parseSettingValue(field: keyof Settings, value: unknown): { ok: true; value: unknown } | { ok: false } {
  const candidate = { ...cloneSettings(DEFAULT_SETTINGS), [field]: value } as Settings;
  const parsed = parseConfigBundle({
    app: CONFIG_APP,
    schemaVersion: CONFIG_VERSION,
    exportedAt: 0,
    settings: candidate,
    strategies: [],
  });
  if (!parsed.ok) return { ok: false };
  return { ok: true, value: parsed.bundle.settings[field] };
}

function parseStrategyValue(id: string, value: unknown): { ok: true; value: Strategy | null } | { ok: false } {
  if (id.startsWith('preset:') || RESERVED_STRATEGY_IDS.has(id)) return { ok: false };
  if (value === null) return { ok: true, value: null };
  const parsed = parseConfigBundle({
    app: CONFIG_APP,
    schemaVersion: CONFIG_VERSION,
    exportedAt: 0,
    settings: cloneSettings(DEFAULT_SETTINGS),
    strategies: [value],
  });
  if (!parsed.ok || parsed.bundle.strategies.length !== 1) return { ok: false };
  const strategy = parsed.bundle.strategies[0];
  if (!strategy || strategy.id !== id) return { ok: false };
  return { ok: true, value: strategy };
}

function errorCodeForWrite(error: unknown): SyncErrorCode {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('QUOTA_BYTES_PER_ITEM')) return 'ITEM_TOO_LARGE';
  if (message.includes('QUOTA_BYTES') || message.includes('MAX_ITEMS')) return 'TOO_LARGE';
  if (message.includes('MAX_WRITE_OPERATIONS') || message.includes('MAX_SUSTAINED_WRITE_OPERATIONS')) {
    return 'RATE_LIMITED';
  }
  return 'FAILED';
}

async function fingerprintMap(strategies: Strategy[]): Promise<Record<string, string>> {
  const entries = await Promise.all(
    strategies.map(async (strategy) => [strategy.id, await fingerprintStrategy(strategy)] as const),
  );
  return Object.fromEntries(entries);
}

export class ConfigSync {
  private meta: LocalSyncState | null = null;
  private loaded = false;
  private syncing = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: ConfigSyncDeps) {}

  status(): SyncStatus {
    const meta = this.meta;
    const enabled = meta?.enabled ?? false;
    let state: SyncStatus['state'];
    if (this.syncing) state = 'syncing';
    else if (meta?.lastError) state = 'error';
    else if (!enabled) state = 'disabled';
    else if (meta?.pending || meta?.lastSyncedAt === null) state = 'pending';
    else state = 'synced';
    return {
      enabled,
      state,
      lastSyncedAt: meta?.lastSyncedAt ?? null,
      error: meta?.lastError ?? null,
      usedBytes: meta?.usedBytes ?? null,
      quotaBytes: SYNC_QUOTA_BYTES,
    };
  }

  waitForIdle(): Promise<void> {
    return this.queue.then(
      () => undefined,
      () => undefined,
    );
  }

  start(
    initial?: { settings: Settings; strategies: Strategy[] },
    preloadedSyncState?: { state: LocalSyncState | null; corrupt: boolean },
  ): Promise<void> {
    return this.enqueue(async () => {
      const local = initial ? toLocalConfig(initial) : undefined;
      await this.ensureLoaded(local, preloadedSyncState);
      let created = false;
      if (!this.meta) {
        this.meta = await this.createState(cloneSettings(DEFAULT_SETTINGS), {}, true, null, INITIAL_CLOCK_STATE);
        created = true;
      }
      const { changed } = await this.observeLocalLocked(local);
      if (changed || created) await this.saveMeta();
      if (this.meta.enabled) this.scheduleInternal(0);
    });
  }

  localChanged(): Promise<void> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      if (!this.meta) return;
      const { changed } = await this.observeLocalLocked();
      if (!changed) return;
      await this.saveMeta();
      if (this.meta.enabled) this.scheduleInternal(SYNC_DEBOUNCE_MS);
    });
  }

  runLocalMutation<T>(mutation: () => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      let result: T | undefined;
      let failure: unknown = null;
      try {
        result = await mutation();
      } catch (error) {
        failure = error;
      }
      if (this.meta) {
        const { changed } = await this.observeLocalLocked();
        if (changed) {
          await this.saveMeta();
          if (this.meta.enabled) this.scheduleInternal(SYNC_DEBOUNCE_MS);
        }
      }
      if (failure !== null) throw failure;
      return result as T;
    });
  }

  schedule(delayMs = SYNC_DEBOUNCE_MS): void {
    if (!this.meta?.enabled) return;
    this.scheduleInternal(delayMs);
  }

  enable(): Promise<SyncStatus> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      if (!this.meta) {
        this.meta = await this.createState(cloneSettings(DEFAULT_SETTINGS), {}, false, null, INITIAL_CLOCK_STATE);
      }
      if (this.meta.lastError === 'LOCAL_CORRUPT') {
        const local = await this.readLocalConfig();
        this.meta.knownSettings = cloneSettings(local.settings);
        this.meta.knownStrategies = await fingerprintMap(local.custom);
        this.meta.clocks = { settings: {}, strategies: {} };
        this.meta.pending = false;
      }
      this.meta.enabled = true;
      this.meta.lastError = null;
      const { changed } = await this.observeLocalLocked();
      if (changed) this.meta.pending = true;
      await this.saveMeta();
      this.syncing = true;
      try {
        await this.syncNowLocked();
      } catch {
        await this.fail('FAILED', true);
      } finally {
        this.syncing = false;
      }
      return this.status();
    });
  }

  disable(): Promise<SyncStatus> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      if (this.meta) {
        this.meta.enabled = false;
        this.meta.pending = false;
        this.meta.lastError = null;
        await this.saveMeta();
      }
      await this.clearRetryAlarm();
      return this.status();
    });
  }

  syncNow(): Promise<SyncStatus> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      if (!this.meta?.enabled) return this.status();
      this.syncing = true;
      try {
        await this.syncNowLocked();
      } catch {
        await this.fail('FAILED', true);
      } finally {
        this.syncing = false;
      }
      return this.status();
    });
  }

  resetCloud(): Promise<SyncStatus> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      if (!this.meta) return this.status();
      let raw: Record<string, unknown>;
      try {
        raw = await this.deps.browser.storageSync.get(null);
      } catch {
        await this.fail('FAILED', true);
        return this.status();
      }
      const keys = Object.keys(raw).filter((key) => key.startsWith(SYNC_KEY_PREFIX));
      try {
        if (keys.length > 0) await this.deps.browser.storageSync.remove(keys);
      } catch (error) {
        await this.fail(errorCodeForWrite(error), errorCodeForWrite(error) === 'RATE_LIMITED');
        return this.status();
      }
      const local = await this.readLocalConfig();
      this.meta.enabled = true;
      this.meta.lastError = null;
      this.meta.pending = false;
      this.meta.clocks = { settings: {}, strategies: {} };
      this.meta.knownSettings = cloneSettings(local.settings);
      this.meta.knownStrategies = await fingerprintMap(local.custom);
      await this.saveMeta();
      this.syncing = true;
      try {
        await this.syncNowLocked();
      } catch {
        await this.fail('FAILED', true);
      } finally {
        this.syncing = false;
      }
      return this.status();
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async ensureLoaded(
    initial?: LocalConfig,
    preloadedSyncState?: { state: LocalSyncState | null; corrupt: boolean },
  ): Promise<void> {
    if (this.loaded) return;
    const read = preloadedSyncState ?? (await this.deps.repo.readSyncState());
    if (read.corrupt) {
      const local = initial ?? (await this.readLocalConfig());
      this.meta = await this.createState(
        cloneSettings(local.settings),
        await fingerprintMap(local.custom),
        false,
        'LOCAL_CORRUPT',
        INITIAL_CLOCK_STATE,
      );
      await this.saveMeta();
    } else {
      this.meta = read.state;
    }
    this.loaded = true;
  }

  private async createState(
    knownSettings: Settings,
    knownStrategies: Record<string, string>,
    enabled: boolean,
    lastError: SyncErrorCode | null,
    hlc: LocalSyncState['hlc'],
  ): Promise<LocalSyncState> {
    return {
      version: 1,
      enabled,
      deviceId: this.deps.id(),
      hlc: { ...hlc },
      knownSettings,
      knownStrategies,
      clocks: { settings: {}, strategies: {} },
      pending: false,
      runtimePending: false,
      lastSyncedAt: null,
      lastError,
      usedBytes: null,
    };
  }

  private async saveMeta(): Promise<void> {
    if (this.meta) await this.deps.repo.setSyncState(this.meta);
  }

  private scheduleInternal(delayMs: number): void {
    if (this.timer) clearTimeout(this.timer);
    const handle = setTimeout(() => {
      this.timer = null;
      if (!this.meta?.enabled) return;
      void this.syncNow().catch(() => {});
    }, delayMs);
    (handle as unknown as { unref?: () => void }).unref?.();
    this.timer = handle;
  }

  private async readLocalConfig(): Promise<LocalConfig> {
    return toLocalConfig(await this.deps.readConfig());
  }

  private async observeLocalLocked(provided?: LocalConfig): Promise<{ changed: boolean; local: LocalConfig }> {
    const local = provided ?? (await this.readLocalConfig());
    if (!this.meta) return { changed: false, local };
    let changed = false;
    for (const field of SYNC_SETTING_FIELDS) {
      if (!deepEqual(local.settings[field], this.meta.knownSettings[field])) {
        const ticked = this.tick();
        this.meta.clocks.settings[field] = ticked;
        changed = true;
      }
    }
    const currentFingerprints = await fingerprintMap(local.custom);
    const known = { ...this.meta.knownStrategies };
    for (const strategy of local.custom) {
      const previous = Object.hasOwn(known, strategy.id) ? known[strategy.id] : undefined;
      if (previous !== currentFingerprints[strategy.id]) {
        this.meta.clocks.strategies[strategy.id] = this.tick();
        changed = true;
      }
    }
    for (const id of Object.keys(known)) {
      if (!Object.hasOwn(currentFingerprints, id)) {
        this.meta.clocks.strategies[id] = this.tick();
        changed = true;
      }
    }
    this.meta.knownSettings = cloneSettings(local.settings);
    this.meta.knownStrategies = currentFingerprints;
    if (changed) this.meta.pending = true;
    return { changed, local };
  }

  private tick(): Clock {
    if (!this.meta) throw new Error('sync state missing');
    const next = tickClock(this.meta.hlc, this.deps.now(), this.meta.deviceId);
    this.meta.hlc = next.state;
    return next.clock;
  }

  private async parseRemote(raw: Record<string, unknown>): Promise<ParsedRemote> {
    const keys = Object.keys(raw).filter((key) => key.startsWith(SYNC_KEY_PREFIX));
    if (keys.length === 0) return { kind: 'empty' };
    if (!Object.hasOwn(raw, SYNC_META_KEY)) return { kind: 'error', code: 'INCOMPLETE' };
    const meta = raw[SYNC_META_KEY];
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return { kind: 'error', code: 'INVALID_DATA' };
    const version = (meta as Record<string, unknown>).v;
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
      return { kind: 'error', code: 'INVALID_DATA' };
    }
    if (version > SYNC_SCHEMA_VERSION) return { kind: 'error', code: 'UNSUPPORTED_VERSION' };

    const snapshot: SyncRemoteSnapshot = {
      settings: Object.create(null) as SyncRemoteSnapshot['settings'],
      strategies: Object.create(null) as SyncRemoteSnapshot['strategies'],
    };
    type ParsedEntry =
      | { ok: true; kind: 'setting'; field: SyncSettingField; clock: Clock; value: unknown }
      | { ok: true; kind: 'strategy'; id: string; clock: Clock; value: Strategy | null }
      | { ok: false };
    const keysToParse = keys.filter((key) => key !== SYNC_META_KEY);
    const entries = await Promise.all(
      keysToParse.map(async (key): Promise<ParsedEntry> => {
        if (key.startsWith(SYNC_SETTING_PREFIX)) {
          const field = key.slice(SYNC_SETTING_PREFIX.length);
          if (!isSyncSettingField(field)) return { ok: false };
          const decoded = await decodeSyncRecord(raw[key]);
          if (!decoded) return { ok: false };
          const value = parseSettingValue(field, decoded.value);
          if (!value.ok) return { ok: false };
          return { ok: true, kind: 'setting', field, clock: decoded.clock, value: value.value };
        }
        if (key.startsWith(SYNC_STRATEGY_PREFIX)) {
          const id = key.slice(SYNC_STRATEGY_PREFIX.length);
          if (!id) return { ok: false };
          const decoded = await decodeSyncRecord(raw[key]);
          if (!decoded) return { ok: false };
          const value = parseStrategyValue(id, decoded.value);
          if (!value.ok) return { ok: false };
          return { ok: true, kind: 'strategy', id, clock: decoded.clock, value: value.value };
        }
        return { ok: false };
      }),
    );
    for (const entry of entries) {
      if (!entry.ok) return { kind: 'error', code: 'INVALID_DATA' };
      if (entry.kind === 'setting') {
        snapshot.settings[entry.field] = { clock: entry.clock, value: entry.value };
      } else {
        snapshot.strategies[entry.id] = { clock: entry.clock, value: entry.value };
      }
    }
    return { kind: 'ok', snapshot };
  }

  private async syncNowLocked(): Promise<void> {
    const meta = this.meta;
    if (!meta || !meta.enabled) return;
    const { local } = await this.observeLocalLocked();
    const nowMs = this.deps.now();

    let raw: Record<string, unknown>;
    try {
      raw = await this.deps.browser.storageSync.get(null);
    } catch {
      await this.fail('FAILED', true);
      return;
    }

    let parsed: ParsedRemote;
    try {
      parsed = await this.parseRemote(raw);
    } catch {
      await this.fail('INVALID_DATA', false);
      return;
    }
    if (parsed.kind === 'error') {
      await this.fail(parsed.code, false);
      return;
    }
    const snapshot = parsed.kind === 'ok' ? parsed.snapshot : EMPTY_SNAPSHOT;

    for (const record of Object.values(snapshot.settings)) meta.hlc = observeClock(meta.hlc, record.clock);
    for (const record of Object.values(snapshot.strategies)) meta.hlc = observeClock(meta.hlc, record.clock);

    const merged = mergeSyncConfig({
      settings: local.settings,
      strategies: local.custom,
      clocks: meta.clocks,
      hlc: meta.hlc,
      remote: snapshot,
      remoteInitialized: parsed.kind === 'ok',
      builtinIds: local.builtinIds,
      deviceId: meta.deviceId,
      now: nowMs,
    });
    meta.hlc = merged.hlc;

    const liveIds = new Set(merged.strategies.map((strategy) => strategy.id));
    const pruneIds = new Set<string>();
    for (const [id, clock] of Object.entries(merged.clocks.strategies)) {
      if (liveIds.has(id)) continue;
      if (clock[0] < nowMs - SYNC_TOMBSTONE_TTL_MS) pruneIds.add(id);
    }
    for (const id of pruneIds) delete merged.clocks.strategies[id];

    let hasDeferredLocalEdit = false;
    for (const field of merged.deferredFields) {
      const remoteRecord = snapshot.settings[field];
      const localClock = merged.clocks.settings[field];
      if (!remoteRecord || !localClock) continue;
      if (compareClock(localClock, remoteRecord.clock) >= 0) hasDeferredLocalEdit = true;
    }

    const settingsChanged = !deepEqual(merged.settings, local.settings);
    const strategiesChanged = !deepEqual(merged.strategies, local.custom);
    const configChanged = settingsChanged || strategiesChanged;
    const builtins = local.strategies.filter((strategy) => strategy.builtin);
    const nextConfig = { settings: merged.settings, strategies: [...builtins, ...merged.strategies] };
    const nextKnownStrategies = await fingerprintMap(merged.strategies);
    if (configChanged) {
      try {
        await this.deps.writeConfig(nextConfig);
      } catch {
        await this.fail('FAILED', false);
        return;
      }
    }

    meta.clocks = merged.clocks;
    meta.knownSettings = cloneSettings(merged.settings);
    meta.knownStrategies = nextKnownStrategies;
    if (configChanged || meta.runtimePending === true) {
      try {
        await this.deps.applyRuntime(nextConfig);
        meta.runtimePending = false;
      } catch {
        meta.runtimePending = true;
        await this.fail('FAILED', false);
        return;
      }
    }

    const publish: Record<string, unknown> = {};
    const removeKeys: string[] = [];
    for (const id of pruneIds) {
      if (snapshot.strategies[id]) removeKeys.push(strategyRecordKey(id));
    }
    if (parsed.kind === 'empty') publish[SYNC_META_KEY] = { v: SYNC_SCHEMA_VERSION };

    const deferred = new Set(merged.deferredFields);
    const settingWrites: Array<{ key: string; value: Promise<unknown> }> = [];
    for (const field of SYNC_SETTING_FIELDS) {
      if (deferred.has(field)) continue;
      const clock = merged.clocks.settings[field];
      if (!clock) continue;
      const value = merged.settings[field];
      const remoteRecord = snapshot.settings[field];
      if (
        remoteRecord &&
        remoteRecord.clock[0] === clock[0] &&
        remoteRecord.clock[1] === clock[1] &&
        remoteRecord.clock[2] === clock[2] &&
        deepEqual(remoteRecord.value, value)
      ) {
        continue;
      }
      settingWrites.push({ key: settingRecordKey(field), value: encodeSyncRecord(clock, value) });
    }
    const encodedSettings = await Promise.all(settingWrites.map((entry) => entry.value));
    settingWrites.forEach((entry, index) => {
      publish[entry.key] = encodedSettings[index];
    });

    const strategyWrites: Array<{ key: string; value: Promise<unknown> }> = [];
    const mergedById = new Map(merged.strategies.map((strategy) => [strategy.id, strategy]));
    for (const [id, clock] of Object.entries(merged.clocks.strategies)) {
      const remoteRecord = snapshot.strategies[id];
      const strategy = mergedById.get(id);
      if (strategy) {
        if (
          remoteRecord &&
          remoteRecord.clock[0] === clock[0] &&
          remoteRecord.clock[1] === clock[1] &&
          remoteRecord.clock[2] === clock[2] &&
          deepEqual(remoteRecord.value, strategy)
        ) {
          continue;
        }
        strategyWrites.push({ key: strategyRecordKey(id), value: encodeSyncRecord(clock, strategy) });
      } else {
        if (
          remoteRecord &&
          remoteRecord.clock[0] === clock[0] &&
          remoteRecord.clock[1] === clock[1] &&
          remoteRecord.clock[2] === clock[2] &&
          remoteRecord.value === null
        ) {
          continue;
        }
        strategyWrites.push({ key: strategyRecordKey(id), value: encodeSyncRecord(clock, null) });
      }
    }
    const encodedStrategies = await Promise.all(strategyWrites.map((entry) => entry.value));
    strategyWrites.forEach((entry, index) => {
      publish[entry.key] = encodedStrategies[index];
    });

    const candidate: Record<string, unknown> = { ...raw };
    for (const key of removeKeys) delete candidate[key];
    for (const [key, value] of Object.entries(publish)) candidate[key] = value;
    const hasWrites = Object.keys(publish).length > 0 || removeKeys.length > 0;
    if (hasWrites || hasDeferredLocalEdit) meta.pending = true;

    const quota = checkSyncQuota(candidate);
    if (!quota.ok) {
      await this.fail(quota.code, false);
      return;
    }

    if (hasWrites) {
      try {
        if (removeKeys.length > 0) await this.deps.browser.storageSync.remove(removeKeys);
        if (Object.keys(publish).length > 0) await this.deps.browser.storageSync.set(publish);
      } catch (error) {
        const code = errorCodeForWrite(error);
        await this.fail(code, code === 'RATE_LIMITED' || code === 'FAILED');
        return;
      }
    }

    meta.pending = hasDeferredLocalEdit;
    meta.lastError = null;
    meta.lastSyncedAt = nowMs;
    meta.usedBytes = totalSyncBytes(candidate);
    await this.saveMeta();
    await this.clearRetryAlarm();
  }

  private async fail(code: SyncErrorCode, retry: boolean): Promise<void> {
    if (this.meta) {
      this.meta.lastError = code;
      await this.saveMeta();
    }
    if (retry) {
      try {
        await this.deps.browser.createAlarm(ALARM_SYNC, { delayInMinutes: SYNC_RETRY_ALARM_MINUTES });
      } catch {
        // The next local/remote change or startup still retries.
      }
    }
  }

  private async clearRetryAlarm(): Promise<void> {
    try {
      await this.deps.browser.clearAlarm(ALARM_SYNC);
    } catch {
      // Best effort; a stale alarm only causes one extra no-op sync.
    }
  }
}
