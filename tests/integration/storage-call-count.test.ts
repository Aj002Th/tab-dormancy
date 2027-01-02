import { describe, expect, it, vi } from 'vitest';
import { TabDormancyService } from '../../src/background/service';
import { Repo } from '../../src/platform/storage';
import { STORAGE_KEYS } from '../../src/shared/constants';
import { CountingStorage } from '../helpers/counting-storage';
import { FakeBrowser } from './fake-browser';

const NOW = 1_000_000;

function setup() {
  const browser = new FakeBrowser();
  const local = new CountingStorage();
  const session = new CountingStorage();
  browser.storageLocal = local;
  browser.storageSession = session;
  const repo = new Repo(local, session, () => NOW);
  let counter = 0;
  const service = new TabDormancyService({
    browser,
    repo,
    now: () => NOW,
    id: () => `id-${counter++}`,
    userAgent: () => 'Mozilla/5.0 Chrome/132.0.0.0',
  });
  return { browser, local, session, service };
}

describe('storage call counts', () => {
  it('reads settings and strategies once per explicit sync', async () => {
    vi.useFakeTimers();
    try {
      const { service, local } = setup();
      await service.bootstrap();
      await service.syncNow();
      local.reset();
      await service.syncNow();
      expect(local.getKeys.filter((key) => key === STORAGE_KEYS.settings)).toHaveLength(1);
      expect(local.getKeys.filter((key) => key === STORAGE_KEYS.strategies)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads settings and strategies once during cold bootstrap', async () => {
    vi.useFakeTimers();
    try {
      const { service, local } = setup();
      await service.bootstrap();
      expect(local.getKeys.filter((key) => key === STORAGE_KEYS.settings)).toHaveLength(1);
      expect(local.getKeys.filter((key) => key === STORAGE_KEYS.strategies)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
