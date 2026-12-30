// @vitest-environment happy-dom
import { h, render } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InstallInfo } from '../../src/platform/install-info';
import { setLocale } from '../../src/shared/i18n';
import type { StateSnapshot } from '../../src/shared/types';
import { DiagnosticsPage } from '../../src/ui/dashboard/DiagnosticsPage';

const mockState = vi.hoisted(() => ({
  promise: Promise.resolve({ installType: 'unknown', unpacked: false } as InstallInfo),
}));

vi.mock('../../src/platform/install-info', () => ({
  getInstallInfo: () => mockState.promise,
}));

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

describe('diagnostics install info', () => {
  it('shows unknown until detection resolves, then the real label and extension id', async () => {
    setLocale('zh');
    let resolveInstall: (info: InstallInfo) => void = () => {};
    mockState.promise = new Promise<InstallInfo>((resolve) => {
      resolveInstall = resolve;
    });
    vi.stubGlobal('chrome', {
      runtime: {
        id: 'abcdefghijklmnopabcdefghijklmnop',
        getManifest: () => ({ version: '0.0.0-test' }),
        sendMessage: vi.fn(async (request: { type: string }) => {
          if (request.type === 'state.get') return { ok: true, data: snapshot };
          return { ok: false, error: 'NOT_FOUND', message: 'unknown' };
        }),
      },
    });
    container = document.createElement('div');
    document.body.append(container);
    render(h(DiagnosticsPage, {}), container);

    await vi.waitFor(() => {
      expect(container?.querySelector('[data-testid="diagnostics-install-type"]')?.textContent).toBe('未知');
    });
    expect(container?.querySelector('[data-testid="diagnostics-extension-id"]')?.textContent).toBe(
      'abcdefghijklmnopabcdefghijklmnop',
    );

    resolveInstall({ installType: 'development', unpacked: true });
    await vi.waitFor(() => {
      expect(container?.querySelector('[data-testid="diagnostics-install-type"]')?.textContent).toBe(
        '未打包（开发者加载）',
      );
    });
  });
});
