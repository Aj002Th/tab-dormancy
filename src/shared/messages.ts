import type { ErrorCode } from './errors';
import type { CleanupPreview, HistoryQuery, RestoreOptions, SettingsPatch, Strategy } from './types';

export type StrategyPreview = CleanupPreview & { signature: string };

export type Request =
  | { type: 'state.get' }
  | { type: 'cleanup.preview'; source: 'popup' | 'dashboard' }
  | { type: 'cleanup.run'; source: 'popup' | 'dashboard'; strategyId?: string }
  | { type: 'tabs.list' }
  | { type: 'history.query'; query: HistoryQuery }
  | { type: 'history.restore'; ids: string[]; options: RestoreOptions }
  | { type: 'history.delete'; ids: string[] }
  | { type: 'history.clear' }
  | { type: 'strategy.preview'; strategy: Strategy }
  | { type: 'strategy.save'; strategy: Strategy; previewSignature?: string }
  | { type: 'strategy.activate'; id: string }
  | { type: 'strategy.delete'; id: string }
  | { type: 'quick.set'; ids: string[] }
  | { type: 'quick.preview' }
  | { type: 'settings.update'; patch: SettingsPatch }
  | { type: 'config.export' }
  | { type: 'config.import'; bundle: unknown }
  | { type: 'sync.status' }
  | { type: 'sync.enable' }
  | { type: 'sync.disable' }
  | { type: 'sync.retry' }
  | { type: 'sync.reset' }
  | { type: 'debug.simulate-idle' };

export type Response<T> = { ok: true; data: T } | { ok: false; error: ErrorCode; message: string };
