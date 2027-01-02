import { isClock, isClockState } from '../core/sync/clock';
import {
  DEFAULT_PROTECTED_PATTERNS,
  DEFAULT_SETTINGS,
  LIMITS,
  SETTINGS_RANGES,
  STORAGE_KEYS,
} from '../shared/constants';
import { isLanguage, languageOf } from '../shared/language';
import { isValidProtectedPattern, normalizeProtectedPatterns } from '../shared/protection';
import { isTheme, themeOf } from '../shared/theme';
import type {
  CleanupLock,
  CleanupRun,
  ClosedTabRecord,
  ClosedTabSummary,
  LastCleanup,
  LocalSyncState,
  Meta,
  Settings,
  Strategy,
} from '../shared/types';

export interface StorageArea {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
  clear(): Promise<void>;
}

export class Repo {
  constructor(
    private readonly local: StorageArea,
    private readonly session: StorageArea,
    private readonly now: () => number = Date.now,
  ) {}

  async getMeta(): Promise<Meta | null> {
    const value = (await this.local.get(STORAGE_KEYS.meta))[STORAGE_KEYS.meta];
    return isMeta(value) ? value : null;
  }

  async setMeta(meta: Meta): Promise<void> {
    await this.local.set({ [STORAGE_KEYS.meta]: meta });
  }

  async getSettings(): Promise<Settings> {
    const value = (await this.local.get(STORAGE_KEYS.settings))[STORAGE_KEYS.settings];
    return this.restoreSettings(value);
  }

  private async restoreSettings(value: unknown): Promise<Settings> {
    const settings = normalizeSettings(value);
    if (settings) {
      if (!isSettings(value)) await this.local.set({ [STORAGE_KEYS.settings]: settings });
      return settings;
    }
    if (value !== undefined) await this.backupCorrupt(STORAGE_KEYS.settings, value);
    await this.local.set({ [STORAGE_KEYS.settings]: DEFAULT_SETTINGS });
    return DEFAULT_SETTINGS;
  }

  async setSettings(settings: Settings): Promise<void> {
    await this.local.set({ [STORAGE_KEYS.settings]: settings });
  }

  async setConfig(settings: Settings, strategies: Strategy[]): Promise<void> {
    await this.local.set({
      [STORAGE_KEYS.settings]: settings,
      [STORAGE_KEYS.strategies]: strategies,
    });
  }

  async getStrategies(): Promise<Strategy[]> {
    const value = (await this.local.get(STORAGE_KEYS.strategies))[STORAGE_KEYS.strategies];
    return this.restoreStrategies(value);
  }

  private async restoreStrategies(value: unknown): Promise<Strategy[]> {
    if (Array.isArray(value) && value.every(isStrategy)) return value;
    if (value !== undefined) await this.backupCorrupt(STORAGE_KEYS.strategies, value);
    return [];
  }

  async setStrategies(strategies: Strategy[]): Promise<void> {
    await this.local.set({ [STORAGE_KEYS.strategies]: strategies });
  }

  async getHistoryIndex(): Promise<ClosedTabSummary[]> {
    const value = (await this.local.get(STORAGE_KEYS.historyIndex))[STORAGE_KEYS.historyIndex];
    return this.restoreHistoryIndex(value);
  }

  private async restoreHistoryIndex(value: unknown): Promise<ClosedTabSummary[]> {
    if (Array.isArray(value) && value.every(isSummary)) return value;
    if (value !== undefined) await this.backupCorrupt(STORAGE_KEYS.historyIndex, value);
    return [];
  }

  async getBootstrapData(): Promise<{
    meta: Meta | null;
    settings: Settings;
    strategies: Strategy[];
    cleanupRun: CleanupRun | null;
    historyIndex: ClosedTabSummary[];
    syncState: { state: LocalSyncState | null; corrupt: boolean };
  }> {
    const raw = await this.local.get([
      STORAGE_KEYS.meta,
      STORAGE_KEYS.settings,
      STORAGE_KEYS.strategies,
      STORAGE_KEYS.cleanupRun,
      STORAGE_KEYS.historyIndex,
      STORAGE_KEYS.syncState,
    ]);
    return {
      meta: isMeta(raw[STORAGE_KEYS.meta]) ? (raw[STORAGE_KEYS.meta] as Meta) : null,
      settings: await this.restoreSettings(raw[STORAGE_KEYS.settings]),
      strategies: await this.restoreStrategies(raw[STORAGE_KEYS.strategies]),
      cleanupRun: isRun(raw[STORAGE_KEYS.cleanupRun]) ? (raw[STORAGE_KEYS.cleanupRun] as CleanupRun) : null,
      historyIndex: await this.restoreHistoryIndex(raw[STORAGE_KEYS.historyIndex]),
      syncState: await this.restoreSyncState(raw[STORAGE_KEYS.syncState]),
    };
  }

  async setHistoryIndex(index: ClosedTabSummary[]): Promise<void> {
    await this.local.set({ [STORAGE_KEYS.historyIndex]: index });
  }

  async beginCleanup(input: { index: ClosedTabSummary[]; records: ClosedTabRecord[]; run: CleanupRun }): Promise<void> {
    const items: Record<string, unknown> = {
      [STORAGE_KEYS.historyIndex]: input.index,
      [STORAGE_KEYS.cleanupRun]: input.run,
    };
    for (const record of input.records) items[`${STORAGE_KEYS.historyItemPrefix}${record.id}`] = record;
    await this.local.set(items);
  }

  async finishCleanup(input: {
    index: ClosedTabSummary[];
    records: ClosedTabRecord[];
    removedRecordIds: string[];
    lastCleanup: LastCleanup;
  }): Promise<void> {
    const items: Record<string, unknown> = {
      [STORAGE_KEYS.historyIndex]: input.index,
      [STORAGE_KEYS.lastCleanup]: input.lastCleanup,
    };
    for (const record of input.records) items[`${STORAGE_KEYS.historyItemPrefix}${record.id}`] = record;
    await this.local.set(items);
    const removeKeys = new Set(input.removedRecordIds.map((id) => `${STORAGE_KEYS.historyItemPrefix}${id}`));
    removeKeys.add(STORAGE_KEYS.cleanupRun);
    await this.local.remove([...removeKeys]);
  }

  async completeCleanup(lastCleanup: LastCleanup): Promise<void> {
    await this.local.set({ [STORAGE_KEYS.lastCleanup]: lastCleanup });
    await this.local.remove([STORAGE_KEYS.cleanupRun, STORAGE_KEYS.cleanupLock]);
  }

  async getHistoryRecords(ids: string[]): Promise<ClosedTabRecord[]> {
    if (ids.length === 0) return [];
    const keys = ids.map((id) => `${STORAGE_KEYS.historyItemPrefix}${id}`);
    const raw = await this.local.get(keys);
    const records: ClosedTabRecord[] = [];
    for (const key of keys) {
      const value = raw[key];
      if (isRecord(value)) records.push(value);
      else if (value !== undefined) await this.backupCorrupt(key, value);
    }
    return records;
  }

  async setHistoryRecords(records: ClosedTabRecord[]): Promise<void> {
    const items: Record<string, unknown> = {};
    for (const record of records) items[`${STORAGE_KEYS.historyItemPrefix}${record.id}`] = record;
    await this.local.set(items);
  }

  async saveHistory(index: ClosedTabSummary[], records: ClosedTabRecord[]): Promise<void> {
    const items: Record<string, unknown> = { [STORAGE_KEYS.historyIndex]: index };
    for (const record of records) items[`${STORAGE_KEYS.historyItemPrefix}${record.id}`] = record;
    await this.local.set(items);
  }

  async deleteHistoryRecords(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.local.remove(ids.map((id) => `${STORAGE_KEYS.historyItemPrefix}${id}`));
  }

  async getCleanupLock(): Promise<CleanupLock | null> {
    const value = (await this.local.get(STORAGE_KEYS.cleanupLock))[STORAGE_KEYS.cleanupLock];
    return isLock(value) ? value : null;
  }

  async setCleanupLock(lock: CleanupLock): Promise<void> {
    await this.local.set({ [STORAGE_KEYS.cleanupLock]: lock });
  }

  async clearCleanupLock(): Promise<void> {
    await this.local.remove(STORAGE_KEYS.cleanupLock);
  }

  async getCleanupRun(): Promise<CleanupRun | null> {
    const value = (await this.local.get(STORAGE_KEYS.cleanupRun))[STORAGE_KEYS.cleanupRun];
    return isRun(value) ? value : null;
  }

  async setCleanupRun(run: CleanupRun): Promise<void> {
    await this.local.set({ [STORAGE_KEYS.cleanupRun]: run });
  }

  async clearCleanupRun(): Promise<void> {
    await this.local.remove(STORAGE_KEYS.cleanupRun);
  }

  async getLastCleanup(): Promise<LastCleanup | null> {
    const value = (await this.local.get(STORAGE_KEYS.lastCleanup))[STORAGE_KEYS.lastCleanup];
    return isLastCleanup(value) ? value : null;
  }

  async setLastCleanup(lastCleanup: LastCleanup): Promise<void> {
    await this.local.set({ [STORAGE_KEYS.lastCleanup]: lastCleanup });
  }

  async getBrowserSessionId(): Promise<string | null> {
    const value = (await this.session.get(STORAGE_KEYS.browserSessionId))[STORAGE_KEYS.browserSessionId];
    return typeof value === 'string' && value.length > 0 ? value : null;
  }

  async setBrowserSessionId(id: string): Promise<void> {
    await this.session.set({ [STORAGE_KEYS.browserSessionId]: id });
  }

  async readSyncState(): Promise<{ state: LocalSyncState | null; corrupt: boolean }> {
    const value = (await this.local.get(STORAGE_KEYS.syncState))[STORAGE_KEYS.syncState];
    return this.restoreSyncState(value);
  }

  private async restoreSyncState(value: unknown): Promise<{ state: LocalSyncState | null; corrupt: boolean }> {
    if (value === undefined) return { state: null, corrupt: false };
    if (isLocalSyncState(value)) return { state: value, corrupt: false };
    await this.backupCorrupt(STORAGE_KEYS.syncState, value);
    await this.local.remove(STORAGE_KEYS.syncState);
    return { state: null, corrupt: true };
  }

  async setSyncState(state: LocalSyncState): Promise<void> {
    await this.local.set({ [STORAGE_KEYS.syncState]: state });
  }

  private async backupCorrupt(key: string, value: unknown): Promise<void> {
    const backupKey = `${STORAGE_KEYS.chaosPrefix}${this.now()}:${encodeURIComponent(key)}`;
    await this.local.set({ [backupKey]: value });
  }
}

function normalizeSettings(value: unknown): Settings | null {
  if (!value || typeof value !== 'object') return null;
  const settings = value as Record<string, unknown>;
  if (
    typeof settings.idleThresholdMinutes !== 'number' ||
    typeof settings.lockCleanupEnabled !== 'boolean' ||
    typeof settings.lockDelayMinutes !== 'number' ||
    typeof settings.historyRetentionDays !== 'number' ||
    typeof settings.activeStrategyId !== 'string'
  ) {
    return null;
  }
  return {
    idleThresholdMinutes: settings.idleThresholdMinutes,
    lockCleanupEnabled: settings.lockCleanupEnabled,
    lockDelayMinutes: settings.lockDelayMinutes,
    historyRetentionDays: settings.historyRetentionDays,
    historyMaxRecords:
      typeof settings.historyMaxRecords === 'number' ? settings.historyMaxRecords : DEFAULT_SETTINGS.historyMaxRecords,
    activeStrategyId: settings.activeStrategyId,
    quickStrategyIds: normalizeQuickIds(settings.quickStrategyIds),
    quickCleanupLimit: normalizeQuickLimit(settings.quickCleanupLimit),
    theme: themeOf(settings.theme),
    language: languageOf(settings.language),
    protectedPatterns: normalizeProtectedPatternList(settings.protectedPatterns),
  };
}

function normalizeProtectedPatternList(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length > LIMITS.maxProtectedPatterns ||
    value.some((item) => typeof item !== 'string' || !isValidProtectedPattern(item))
  ) {
    return [...DEFAULT_PROTECTED_PATTERNS];
  }
  return normalizeProtectedPatterns(value as string[]);
}

// A malformed quick list must never reset the rest of the settings, so it is
// repaired here instead of being treated as a corrupt settings object.
function normalizeQuickIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids = value.filter((id): id is string => typeof id === 'string' && id.length > 0);
  return [...new Set(ids)].slice(0, LIMITS.maxQuickStrategies);
}

function normalizeQuickLimit(value: unknown): number {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= SETTINGS_RANGES.quickCleanupLimit.min &&
    value <= SETTINGS_RANGES.quickCleanupLimit.max
    ? value
    : DEFAULT_SETTINGS.quickCleanupLimit;
}

function isSettings(value: unknown): value is Settings {
  if (!value || typeof value !== 'object') return false;
  const settings = value as Record<string, unknown>;
  return (
    typeof settings.idleThresholdMinutes === 'number' &&
    typeof settings.lockCleanupEnabled === 'boolean' &&
    typeof settings.lockDelayMinutes === 'number' &&
    typeof settings.historyRetentionDays === 'number' &&
    typeof settings.historyMaxRecords === 'number' &&
    typeof settings.activeStrategyId === 'string' &&
    Array.isArray(settings.quickStrategyIds) &&
    settings.quickStrategyIds.every((id) => typeof id === 'string') &&
    typeof settings.quickCleanupLimit === 'number' &&
    Number.isInteger(settings.quickCleanupLimit) &&
    settings.quickCleanupLimit >= SETTINGS_RANGES.quickCleanupLimit.min &&
    settings.quickCleanupLimit <= SETTINGS_RANGES.quickCleanupLimit.max &&
    isTheme(settings.theme) &&
    isLanguage(settings.language) &&
    Array.isArray(settings.protectedPatterns) &&
    settings.protectedPatterns.length <= LIMITS.maxProtectedPatterns &&
    settings.protectedPatterns.every((pattern) => typeof pattern === 'string' && isValidProtectedPattern(pattern))
  );
}

function isStrategy(value: unknown): value is Strategy {
  if (!value || typeof value !== 'object') return false;
  const strategy = value as Record<string, unknown>;
  return (
    typeof strategy.id === 'string' &&
    typeof strategy.name === 'string' &&
    typeof strategy.builtin === 'boolean' &&
    !!strategy.expression &&
    typeof strategy.expression === 'object' &&
    typeof strategy.createdAt === 'number' &&
    typeof strategy.updatedAt === 'number' &&
    (strategy.lastPreviewHash === null || typeof strategy.lastPreviewHash === 'string') &&
    (strategy.lastPreviewAt === null || typeof strategy.lastPreviewAt === 'number')
  );
}

function isSummary(value: unknown): value is ClosedTabSummary {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.id === 'string' &&
    typeof item.url === 'string' &&
    typeof item.title === 'string' &&
    typeof item.domain === 'string' &&
    typeof item.closedAt === 'number' &&
    (item.trigger === 'idle' || item.trigger === 'locked' || item.trigger === 'manual') &&
    (item.status === 'pending' || item.status === 'closed') &&
    (item.restoredAt === null || typeof item.restoredAt === 'number')
  );
}

function isRecord(value: unknown): value is ClosedTabRecord {
  if (!isSummary(value)) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.strategyId === 'string' &&
    typeof item.strategyName === 'string' &&
    typeof item.browserSessionId === 'string' &&
    typeof item.windowId === 'number' &&
    typeof item.groupId === 'number' &&
    typeof item.groupTitle === 'string' &&
    typeof item.groupColor === 'string' &&
    typeof item.groupCollapsed === 'boolean' &&
    typeof item.pinned === 'boolean' &&
    typeof item.index === 'number' &&
    (item.sessionId === null || typeof item.sessionId === 'string') &&
    typeof item.recovered === 'boolean'
  );
}

function isLock(value: unknown): value is CleanupLock {
  if (!value || typeof value !== 'object') return false;
  const lock = value as Record<string, unknown>;
  return typeof lock.runId === 'string' && typeof lock.startedAt === 'number';
}

function isRun(value: unknown): value is CleanupRun {
  if (!value || typeof value !== 'object') return false;
  const run = value as Record<string, unknown>;
  return (
    typeof run.id === 'string' &&
    typeof run.startedAt === 'number' &&
    (run.trigger === 'idle' || run.trigger === 'locked' || run.trigger === 'manual') &&
    typeof run.strategyId === 'string' &&
    typeof run.browserSessionId === 'string' &&
    Array.isArray(run.drafts) &&
    run.drafts.every(isRecord)
  );
}

function isLastCleanup(value: unknown): value is LastCleanup {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.at === 'number' &&
    (item.trigger === 'idle' || item.trigger === 'locked' || item.trigger === 'manual') &&
    typeof item.closed === 'number' &&
    typeof item.failed === 'number' &&
    typeof item.skipped === 'number' &&
    typeof item.durationMs === 'number' &&
    Array.isArray(item.recordIds) &&
    item.recordIds.every((id) => typeof id === 'string')
  );
}

function isMeta(value: unknown): value is Meta {
  if (!value || typeof value !== 'object') return false;
  return typeof (value as Record<string, unknown>).schemaVersion === 'number';
}

const SYNC_ERROR_CODES = new Set([
  'UNSUPPORTED_VERSION',
  'INCOMPLETE',
  'INVALID_DATA',
  'LOCAL_CORRUPT',
  'TOO_LARGE',
  'ITEM_TOO_LARGE',
  'RATE_LIMITED',
  'FAILED',
]);

function isClockMap(value: unknown): value is Record<string, [number, number, string]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.values(value).every(isClock);
}

function isLocalSyncState(value: unknown): value is LocalSyncState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const state = value as Record<string, unknown>;
  if (state.version !== 1 || typeof state.enabled !== 'boolean') return false;
  if (typeof state.deviceId !== 'string' || state.deviceId.length === 0) return false;
  if (!isClockState(state.hlc)) return false;
  if (!isSettings(state.knownSettings)) return false;
  const knownStrategies = state.knownStrategies as Record<string, unknown> | undefined;
  if (
    !knownStrategies ||
    typeof knownStrategies !== 'object' ||
    Array.isArray(knownStrategies) ||
    !Object.values(knownStrategies).every((item) => typeof item === 'string')
  ) {
    return false;
  }
  const clocks = state.clocks as Record<string, unknown> | undefined;
  if (!clocks || typeof clocks !== 'object' || !isClockMap(clocks.settings) || !isClockMap(clocks.strategies)) {
    return false;
  }
  if (typeof state.pending !== 'boolean') return false;
  if (state.lastSyncedAt !== null && (typeof state.lastSyncedAt !== 'number' || !Number.isFinite(state.lastSyncedAt))) {
    return false;
  }
  if (state.lastError !== null && (typeof state.lastError !== 'string' || !SYNC_ERROR_CODES.has(state.lastError))) {
    return false;
  }
  if (state.usedBytes !== null && (typeof state.usedBytes !== 'number' || !Number.isFinite(state.usedBytes))) {
    return false;
  }
  return true;
}
