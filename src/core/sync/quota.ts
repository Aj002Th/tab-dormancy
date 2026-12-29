import { SYNC_MAX_ITEMS, SYNC_QUOTA_BYTES, SYNC_QUOTA_BYTES_PER_ITEM } from './model';

export type SyncQuotaResult = { ok: true } | { ok: false; code: 'TOO_LARGE' | 'ITEM_TOO_LARGE' };

const encoder = new TextEncoder();

export function syncEntryBytes(key: string, value: unknown): number {
  return encoder.encode(JSON.stringify(value)).byteLength + encoder.encode(key).byteLength;
}

export function totalSyncBytes(entries: Record<string, unknown>): number {
  let total = 0;
  for (const [key, value] of Object.entries(entries)) total += syncEntryBytes(key, value);
  return total;
}

export function checkSyncQuota(entries: Record<string, unknown>): SyncQuotaResult {
  if (Object.keys(entries).length > SYNC_MAX_ITEMS) return { ok: false, code: 'TOO_LARGE' };
  let total = 0;
  for (const [key, value] of Object.entries(entries)) {
    const bytes = syncEntryBytes(key, value);
    if (bytes > SYNC_QUOTA_BYTES_PER_ITEM) return { ok: false, code: 'ITEM_TOO_LARGE' };
    total += bytes;
  }
  if (total > SYNC_QUOTA_BYTES) return { ok: false, code: 'TOO_LARGE' };
  return { ok: true };
}
