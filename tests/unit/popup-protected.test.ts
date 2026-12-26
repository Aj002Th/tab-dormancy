// @vitest-environment happy-dom
import { h, render } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '../../src/shared/i18n';
import type { CleanupPreview, StateSnapshot } from '../../src/shared/types';
import { Popup } from '../../src/ui/popup/Popup';

const snapshot = {
  settings: {
    idleThresholdMinutes: 15,
    lockCleanupEnabled: true,
    lockDelayMinutes: 15,
    historyRetentionDays: 30,
    historyMaxRecords: 5_000,
    activeStrategyId: 'preset:standard',
    quickStrategyIds: [],
    quickCleanupLimit: 4,
    theme: 'system',
    language: 'zh',
    protectedPatterns: [],
  },
  strategies: [],
  activeStrategy: {
    id: 'preset:standard',
    name: '标准',
    builtin: true,
    expression: { type: 'all', id: 'root', children: [] },
    createdAt: 0,
    updatedAt: 0,
    lastPreviewHash: null,
    lastPreviewAt: null,
  },
  lastCleanup: null,
  capabilities: { chromeMajor: 121, lastAccessed: true, frozen: true, tabGroups: true, sessions: true },
  warnings: [],
} as StateSnapshot;

const preview: CleanupPreview = {
  matched: 1,
  sample: [],
  totalManagedTabs: 4,
  protectedSkipped: 2,
  strategyId: 'preset:standard',
  strategyName: '标准',
};

let container: HTMLDivElement | null = null;

afterEach(() => {
  if (container) {
    render(null, container);
    container.remove();
    container = null;
  }
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('popup protection feedback', () => {
  it('shows how many matched tabs were skipped by the protection list', async () => {
    setLocale('zh');
    vi.stubGlobal('chrome', {
      runtime: {
        getManifest: () => ({ version: '0.0.0-test' }),
        sendMessage: vi.fn(async (request: { type: string }) => {
          if (request.type === 'state.get') return { ok: true, data: snapshot };
          if (request.type === 'cleanup.preview') return { ok: true, data: preview };
          if (request.type === 'quick.preview') return { ok: true, data: [] };
          return { ok: false, error: 'NOT_FOUND', message: 'unknown' };
        }),
      },
    });
    container = document.createElement('div');
    document.body.append(container);
    render(h(Popup, {}), container);

    await vi.waitFor(() => {
      expect(container?.querySelector('[data-testid="popup-preview-count"]')?.textContent).toBe('1');
    });
    expect(container?.querySelector('[data-testid="popup-protected-skipped"]')?.textContent).toBe(
      '另有 2 个命中标签被保护名单跳过',
    );
    expect(container?.querySelector('[data-testid="cleanup-button"]')?.textContent).toBe('清理 1 个标签');
  });
});
