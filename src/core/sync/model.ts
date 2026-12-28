import type { SyncSettingField } from '../../shared/types';

export const SYNC_SCHEMA_VERSION = 1;
export const SYNC_KEY_PREFIX = 'tds:';
export const SYNC_META_KEY = 'tds:meta';
export const SYNC_SETTING_PREFIX = 'tds:setting:';
export const SYNC_STRATEGY_PREFIX = 'tds:strategy:';

export const SYNC_SETTING_FIELDS = [
  'idleThresholdMinutes',
  'lockCleanupEnabled',
  'lockDelayMinutes',
  'historyRetentionDays',
  'historyMaxRecords',
  'activeStrategyId',
  'quickStrategyIds',
  'quickCleanupLimit',
  'theme',
  'language',
  'protectedPatterns',
] as const satisfies readonly SyncSettingField[];

export const SYNC_QUOTA_BYTES = 102_400;
export const SYNC_QUOTA_BYTES_PER_ITEM = 8_192;
export const SYNC_MAX_ITEMS = 512;
export const SYNC_TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const SYNC_DECOMPRESSED_LIMIT_BYTES = 4 * 1024 * 1024;
export const SYNC_COMPRESSION_THRESHOLD_BYTES = 512;

export function isSyncSettingField(value: string): value is SyncSettingField {
  return (SYNC_SETTING_FIELDS as readonly string[]).includes(value);
}

export function settingRecordKey(field: SyncSettingField): string {
  return `${SYNC_SETTING_PREFIX}${field}`;
}

export function strategyRecordKey(id: string): string {
  return `${SYNC_STRATEGY_PREFIX}${id}`;
}
