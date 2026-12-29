import { describe, expect, it } from 'vitest';
import { decodeSyncRecord, encodeSyncRecord } from '../../src/core/sync/codec';
import type { Clock } from '../../src/shared/types';

const clock: Clock = [1_000, 0, 'device-a'];

function randomText(length: number): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let seed = 0x12345678;
  let out = '';
  for (let index = 0; index < length; index += 1) {
    seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
    out += alphabet[seed % alphabet.length];
  }
  return out;
}

describe('sync record codec', () => {
  it('stores small values raw and decodes them', async () => {
    const encoded = await encodeSyncRecord(clock, { theme: 'dark' });
    expect(encoded).toEqual({ c: clock, v: { theme: 'dark' } });
    expect(await decodeSyncRecord(encoded)).toEqual({ clock, value: { theme: 'dark' } });
  });

  it('round-trips null and primitive values', async () => {
    for (const value of [null, true, 42, '文本']) {
      const encoded = await encodeSyncRecord(clock, value);
      expect(await decodeSyncRecord(encoded)).toEqual({ clock, value });
    }
  });

  it('compresses large repetitive values and round-trips unicode', async () => {
    const value = {
      text: '清理规则'.repeat(500),
      rows: Array.from({ length: 50 }, (_, index) => ({ index, url: 'https://example.com/a/b/c' })),
    };
    const encoded = await encodeSyncRecord(clock, value);
    expect(typeof encoded.z).toBe('string');
    expect(encoded.v).toBeUndefined();
    expect(await decodeSyncRecord(encoded)).toEqual({ clock, value });
  });

  it('keeps incompressible large values raw when compression would be larger', async () => {
    const value = randomText(2_000);
    const encoded = await encodeSyncRecord(clock, value);
    expect(encoded.v).toBe(value);
    expect(encoded.z).toBeUndefined();
    expect(await decodeSyncRecord(encoded)).toEqual({ clock, value });
  });

  it('rejects malformed records', async () => {
    expect(await decodeSyncRecord(null)).toBeNull();
    expect(await decodeSyncRecord([])).toBeNull();
    expect(await decodeSyncRecord({ c: clock })).toBeNull();
    expect(await decodeSyncRecord({ c: clock, v: 1, z: 'x' })).toBeNull();
    expect(await decodeSyncRecord({ c: [1, 0, ''], v: 1 })).toBeNull();
    expect(await decodeSyncRecord({ c: [1, 1.5, 'a'], v: 1 })).toBeNull();
    expect(await decodeSyncRecord({ c: [-1, 0, 'a'], v: 1 })).toBeNull();
    expect(await decodeSyncRecord({ c: [Number.MAX_SAFE_INTEGER + 1, 0, 'a'], v: 1 })).toBeNull();
    expect(await decodeSyncRecord({ c: [1, Number.MAX_SAFE_INTEGER + 1, 'a'], v: 1 })).toBeNull();
    expect(await decodeSyncRecord({ c: clock, z: 123 })).toBeNull();
    expect(await decodeSyncRecord({ c: clock, z: 'not base64!' })).toBeNull();
    expect(await decodeSyncRecord({ c: clock, z: btoa('not gzip') })).toBeNull();
  });

  it('rejects records whose decompressed value exceeds the 4 MiB limit', async () => {
    const encoded = await encodeSyncRecord(clock, 'a'.repeat(4 * 1024 * 1024 + 10));
    expect(typeof encoded.z).toBe('string');
    expect(await decodeSyncRecord(encoded)).toBeNull();
  });
});
