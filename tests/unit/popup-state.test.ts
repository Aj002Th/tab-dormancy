import { describe, expect, it } from 'vitest';
import type { CleanupPreview, CleanupResult, StateSnapshot } from '../../src/shared/types';
import { initialPopupState, popupReducer } from '../../src/ui/popup/state';

const snapshot: StateSnapshot = {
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
    language: 'system',
    protectedPatterns: [],
  },
  strategies: [],
  activeStrategy: {
    id: 'preset:standard',
    name: '标准',
    builtin: true,
    expression: {} as never,
    createdAt: 0,
    updatedAt: 0,
    lastPreviewHash: null,
    lastPreviewAt: null,
  },
  lastCleanup: { at: 1000, trigger: 'manual', closed: 3, failed: 0, skipped: 0, durationMs: 5, recordIds: ['a'] },
  capabilities: { chromeMajor: 121, lastAccessed: true, frozen: true, tabGroups: true, sessions: true },
  warnings: ['测试警告'],
};
const preview: CleanupPreview = {
  matched: 3,
  sample: [],
  totalManagedTabs: 10,
  protectedSkipped: 0,
  strategyId: 'preset:standard',
  strategyName: '标准',
};
const result: CleanupResult = {
  runId: 'r',
  trigger: 'manual',
  closed: 3,
  failed: 0,
  skipped: 0,
  durationMs: 5,
  recordIds: ['a'],
  failures: [],
};

describe('popupReducer', () => {
  it('moves from loading to ready', () => {
    const state = popupReducer(initialPopupState(), { type: 'loaded', snapshot, preview, generation: 0 });
    expect(state.phase).toBe('ready');
    expect(state.preview?.matched).toBe(3);
  });

  it('requires confirmation before running', () => {
    const ready = popupReducer(initialPopupState(), { type: 'loaded', snapshot, preview, generation: 0 });
    const confirm = popupReducer(ready, { type: 'confirm' });
    expect(confirm.phase).toBe('confirm');
    const running = popupReducer(confirm, { type: 'run-start' });
    expect(running.phase).toBe('running');
    const done = popupReducer(running, { type: 'run-done', result });
    expect(done.phase).toBe('done');
    expect(done.result?.closed).toBe(3);
  });

  it('cancels confirmation and handles errors', () => {
    const ready = popupReducer(initialPopupState(), { type: 'loaded', snapshot, preview, generation: 0 });
    const confirm = popupReducer(ready, { type: 'confirm' });
    expect(popupReducer(confirm, { type: 'cancel' }).phase).toBe('ready');
    const error = popupReducer(ready, { type: 'error', message: '失败', generation: 0 });
    expect(error.phase).toBe('error');
    expect(error.error).toBe('失败');
  });

  it('handles preview unavailable: stays ready, retains snapshot, preview null, error set', () => {
    const state = popupReducer(initialPopupState(), {
      type: 'loaded',
      snapshot,
      preview: null,
      error: '无法获取清理预览，请稍后重试。',
      generation: 0,
    });
    expect(state.phase).toBe('ready');
    expect(state.snapshot).toBe(snapshot);
    expect(state.preview).toBeNull();
    expect(state.error).toBe('无法获取清理预览，请稍后重试。');
  });

  it('successful reload after preview failure clears error and restores preview', () => {
    const withError = popupReducer(initialPopupState(), {
      type: 'loaded',
      snapshot,
      preview: null,
      error: '无法获取清理预览，请稍后重试。',
      generation: 0,
    });
    expect(withError.error).not.toBeNull();

    const recovered = popupReducer(withError, { type: 'loaded', snapshot, preview, generation: 0 });
    expect(recovered.phase).toBe('ready');
    expect(recovered.preview).toBe(preview);
    expect(recovered.error).toBeNull();
  });

  it('keeps the current strategy visible while a switch is in flight', () => {
    const ready = popupReducer(initialPopupState(), { type: 'loaded', snapshot, preview, generation: 0 });
    const switching = popupReducer(ready, { type: 'switch-start', generation: 1 });
    expect(switching.phase).toBe('switching');
    expect(switching.snapshot?.activeStrategy.id).toBe('preset:standard');
    expect(switching.preview?.matched).toBe(3);
  });

  it('keeps the previous strategy when activation fails', () => {
    const ready = popupReducer(initialPopupState(), { type: 'loaded', snapshot, preview, generation: 0 });
    const switching = popupReducer(ready, { type: 'switch-start', generation: 1 });
    const failed = popupReducer(switching, {
      type: 'switch-failed',
      message: '请先预览该策略，再启用',
      code: 'PREVIEW_REQUIRED',
      generation: 1,
    });
    expect(failed.phase).toBe('ready');
    expect(failed.snapshot?.activeStrategy.id).toBe('preset:standard');
    expect(failed.preview).toBe(preview);
    expect(failed.error).toBe('请先预览该策略，再启用');
    expect(failed.switchErrorCode).toBe('PREVIEW_REQUIRED');
  });

  it('accepts a refresh started after cleanup finishes', () => {
    const ready = popupReducer(initialPopupState(), { type: 'loaded', snapshot, preview, generation: 0 });
    const done = popupReducer(popupReducer(ready, { type: 'run-start' }), { type: 'run-done', result });
    const refreshing = popupReducer(done, { type: 'reload', generation: 1 });
    const updated = { ...preview, matched: 0 };
    const next = popupReducer(refreshing, { type: 'loaded', snapshot, preview: updated, generation: 1 });
    expect(next.phase).toBe('ready');
    expect(next.preview?.matched).toBe(0);
    expect(next.result).toBeNull();
  });

  it('ignores a stale reload after the strategy switch has failed', () => {
    const ready = popupReducer(initialPopupState(), { type: 'loaded', snapshot, preview, generation: 1 });
    const switching = popupReducer(ready, { type: 'switch-start', generation: 2 });
    const failed = popupReducer(switching, {
      type: 'switch-failed',
      message: '请先预览该策略，再启用',
      code: 'PREVIEW_REQUIRED',
      generation: 2,
    });
    const stale = popupReducer(failed, { type: 'loaded', snapshot, preview, generation: 1 });
    expect(stale).toBe(failed);
  });

  it('remembers which quick item started the run and forgets it on reload', () => {
    const start = { ...initialPopupState(), phase: 'ready' as const, generation: 1 };
    const running = popupReducer(start, { type: 'run-start', via: { id: 'q', name: 'Work' } });
    expect(running).toMatchObject({ phase: 'running', via: { id: 'q', name: 'Work' } });
    const reloaded = popupReducer(running, { type: 'reload', generation: 2 });
    expect(reloaded.via).toBeNull();
  });
});
