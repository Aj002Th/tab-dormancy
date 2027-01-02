import { bench, describe } from 'vitest';
import { TabDormancyService } from '../../src/background/service';
import { Repo } from '../../src/platform/storage';
import { STORAGE_KEYS } from '../../src/shared/constants';
import { FakeBrowser } from '../integration/fake-browser';
import { makeCoreFixture, makeHistoryFixture, NOW } from './fixtures';

const fixture = makeCoreFixture();
const browser = new FakeBrowser();
browser.tabs = fixture.tabs;
browser.windows = fixture.windows;
browser.groups = fixture.groups;
browser.storageLocal.data[STORAGE_KEYS.historyIndex] = makeHistoryFixture();
const repo = new Repo(browser.storageLocal, browser.storageSession, () => NOW);
let counter = 0;
const service = new TabDormancyService({
  browser,
  repo,
  now: () => NOW,
  id: () => `bench-${counter++}`,
  userAgent: () => 'Mozilla/5.0 Chrome/132.0.0.0',
});

await service.bootstrap();
await service.disableConfigSync();
const preview = await service.previewStrategy({ ...fixture.strategy, id: '' });
const saved = await service.saveStrategy({ ...fixture.strategy, id: '' }, preview.signature);
await service.activateStrategy(saved.id);

describe('service read paths', () => {
  bench('previewCleanup (500 tabs, complex active strategy)', async () => {
    await service.previewCleanup();
  });

  bench('listTabs (500 tabs, complex active strategy)', async () => {
    await service.listTabs();
  });

  bench('queryHistory (5000 summaries, text query)', async () => {
    await service.queryHistory({ query: 'docs', page: 1, pageSize: 50 });
  });
});
