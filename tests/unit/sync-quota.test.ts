import { describe, expect, it } from 'vitest';
import { SYNC_MAX_ITEMS, SYNC_QUOTA_BYTES, SYNC_QUOTA_BYTES_PER_ITEM } from '../../src/core/sync/model';
import { checkSyncQuota, syncEntryBytes, totalSyncBytes } from '../../src/core/sync/quota';

describe('sync quota accounting', () => {
  it('counts key and value bytes as UTF-8', () => {
    expect(syncEntryBytes('键', 1)).toBe(3 + 1);
    expect(syncEntryBytes('key', '值')).toBe(3 + 5); // key + JSON quotes + 3 UTF-8 bytes
    expect(totalSyncBytes({ 键: 1, a: 'x' })).toBe(4 + 4);
  });

  it('rejects an item over the per-item limit using byte length of non-ASCII keys', () => {
    const key = '键'.repeat(Math.floor((SYNC_QUOTA_BYTES_PER_ITEM - 2) / 3) + 1);
    expect(key.length).toBeLessThan(SYNC_QUOTA_BYTES_PER_ITEM - 2);
    expect(checkSyncQuota({ [key]: 1 })).toEqual({ ok: false, code: 'ITEM_TOO_LARGE' });
  });

  it('rejects too many keys and total bytes over the quota', () => {
    const many = Object.fromEntries(Array.from({ length: SYNC_MAX_ITEMS + 1 }, (_, index) => [`k${index}`, 1]));
    expect(checkSyncQuota(many)).toEqual({ ok: false, code: 'TOO_LARGE' });

    const chunk = 'x'.repeat(8_000);
    const entries = Object.fromEntries(Array.from({ length: 13 }, (_, index) => [`k${index}`, chunk]));
    expect(totalSyncBytes(entries)).toBeGreaterThan(SYNC_QUOTA_BYTES);
    expect(checkSyncQuota(entries)).toEqual({ ok: false, code: 'TOO_LARGE' });
  });

  it('accepts entries within all limits', () => {
    expect(checkSyncQuota({ 'tds:meta': { v: 1 } })).toEqual({ ok: true });
  });
});
