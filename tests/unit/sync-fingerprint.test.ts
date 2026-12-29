import { describe, expect, it } from 'vitest';
import { fingerprintStrategy } from '../../src/core/sync/fingerprint';
import type { Strategy } from '../../src/shared/types';

const base: Strategy = {
  id: 'custom-1',
  name: '自定义',
  builtin: false,
  expression: { type: 'condition', id: 'c', fact: 'pinned', op: 'is', value: true },
  createdAt: 10,
  updatedAt: 20,
  lastPreviewHash: null,
  lastPreviewAt: null,
};

describe('strategy fingerprint', () => {
  it('is a stable sha256 hex fingerprint of the full strategy', async () => {
    const first = await fingerprintStrategy(base);
    const second = await fingerprintStrategy({ ...base });
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(second).toBe(first);
  });

  it('changes when name, updatedAt, or expression changes', async () => {
    const original = await fingerprintStrategy(base);
    expect(await fingerprintStrategy({ ...base, name: '改名' })).not.toBe(original);
    expect(await fingerprintStrategy({ ...base, updatedAt: 21 })).not.toBe(original);
    expect(
      await fingerprintStrategy({
        ...base,
        expression: { type: 'condition', id: 'c', fact: 'pinned', op: 'is', value: false },
      }),
    ).not.toBe(original);
  });
});
