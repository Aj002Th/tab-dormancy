import { DEFAULT_LANGUAGE } from './language';
import { DEFAULT_THEME } from './theme';
import type { Settings } from './types';

export const SCHEMA_VERSION = 1;

export const ALARM_LOCKED = 'tab-dormancy:locked';
export const ALARM_SYNC = 'tab-dormancy:sync';

export const TAB_GROUP_ID_NONE = -1;

export const STORAGE_KEYS = {
  meta: 'meta',
  settings: 'settings',
  strategies: 'strategies',
  historyIndex: 'history:index',
  cleanupLock: 'cleanup:lock',
  cleanupRun: 'cleanup:run',
  lastCleanup: 'lastCleanup',
  browserSessionId: 'browserSessionId',
  syncState: 'sync:state',
  historyItemPrefix: 'history:item:',
  chaosPrefix: 'corrupt:',
} as const;

export const DEFAULT_PROTECTED_PATTERNS: readonly string[] = [
  'chrome://settings*',
  'chrome://downloads*',
  'chrome://file-manager*',
  'chrome://extensions*',
  'chrome://flags*',
  'chrome://history*',
  'chrome://bookmarks*',
  'chrome://passwords*',
  'chrome://version*',
  'chrome://apps*',
  'edge://settings*',
  'edge://downloads*',
  'edge://extensions*',
  'edge://flags*',
  'edge://history*',
  'edge://favorites*',
  'edge://version*',
  'edge://apps*',
  'chrome-extension://*',
  'devtools://*',
  'about:*',
  'view-source:*',
  'data:*',
  'blob:*',
  'filesystem:*',
];

export const DEFAULT_SETTINGS: Settings = {
  idleThresholdMinutes: 15,
  lockCleanupEnabled: true,
  lockDelayMinutes: 15,
  historyRetentionDays: 30,
  historyMaxRecords: 5_000,
  activeStrategyId: 'preset:standard',
  quickStrategyIds: [],
  quickCleanupLimit: 4,
  theme: DEFAULT_THEME,
  language: DEFAULT_LANGUAGE,
  protectedPatterns: [...DEFAULT_PROTECTED_PATTERNS],
};

export const LIMITS = {
  maxDepth: 8,
  maxNodes: 200,
  maxChildren: 20,
  maxStringLength: 512,
  maxDomainList: 50,
  maxNumber: 525_600,
  maxProtectedPatterns: 100,
  maxHistory: 5_000,
  maxStrategies: 200,
  maxQuickStrategies: 8,
  historyPageSize: 50,
  cleanupConcurrency: 16,
  restoreConcurrency: 64,
  lockStaleMs: 120_000,
  pendingRunStaleMs: 300_000,
  strategyNameLength: 80,
} as const;

export const SETTINGS_RANGES = {
  idleThresholdMinutes: { min: 1, max: 1_440 },
  lockDelayMinutes: { min: 0, max: 1_440 },
  historyRetentionDays: { min: 1, max: 365 },
  historyMaxRecords: { min: 1, max: LIMITS.maxHistory },
  quickCleanupLimit: { min: 1, max: LIMITS.maxQuickStrategies },
} as const;
