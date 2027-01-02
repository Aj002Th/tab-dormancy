import { detectCapabilities } from '../core/capabilities';
import { planCleanup, planCleanupWithFacts, revalidatePlannedTab } from '../core/cleaner';
import { type ConfigIssue, createConfigBundle, parseConfigBundle } from '../core/config';
import { buildManagedFacts, type ManagedFacts } from '../core/facts';
import { buildClosedRecords, markRestored, planRestore, type RestoreGroup, toSummary } from '../core/history';
import { selectExpired } from '../core/retention';
import { compileExpr } from '../core/rules/evaluate';
import { createPresetStrategies } from '../core/rules/presets';
import { signatureOf } from '../core/rules/signature';
import { validateExpr, validateStrategy, validationMessage } from '../core/rules/validate';
import { requireStrategy, unsupportedFacts } from '../core/strategies';
import type { Browser } from '../platform/browser';
import type { Repo } from '../platform/storage';
import { runWithConcurrency } from '../shared/async';
import { ALARM_LOCKED, LIMITS, SCHEMA_VERSION, SETTINGS_RANGES } from '../shared/constants';
import { AppError } from '../shared/errors';
import { setLocale, t } from '../shared/i18n';
import { browserLanguages, isLanguage, resolveLocale } from '../shared/language';
import type { PopupLoadResult, StrategyPreview, TabsOverview } from '../shared/messages';
import { compileProtection, isValidProtectedPattern, normalizeProtectedPatterns } from '../shared/protection';
import { isTheme } from '../shared/theme';
import type {
  Capabilities,
  CleanupPlan,
  CleanupPreview,
  CleanupResult,
  CleanupRun,
  ClosedTabRecord,
  ClosedTabSummary,
  ConfigBundle,
  ConfigImportResult,
  HistoryQuery,
  HistoryQueryResult,
  Language,
  PlannedTab,
  QuickStrategyItem,
  QuickStrategyStatus,
  RestoreOptions,
  RestoreResult,
  Settings,
  SettingsPatch,
  StateSnapshot,
  Strategy,
  SyncStatus,
  TabListItem,
  Trigger,
} from '../shared/types';
import { isNewTabUrl } from '../shared/url';
import { ConfigSync } from './config-sync';

export type ServiceDeps = {
  browser: Browser;
  repo: Repo;
  now: () => number;
  id: () => string;
  userAgent: () => string;
};

type CleanupContext = {
  settings: Settings;
  strategies: Strategy[];
  caps: Capabilities;
  tabs: chrome.tabs.Tab[];
  windows: chrome.windows.Window[];
  groups: chrome.tabGroups.TabGroup[];
  managed: ManagedFacts;
};

export class TabDormancyService {
  private bootstrapPromise: Promise<void> | null = null;
  private capabilities: Capabilities | null = null;
  private running = false;
  private historyRevision = 0;
  private settingsRevision = 0;
  private cleanupFinalize: Promise<void> | null = null;
  private readonly configSync: ConfigSync;

  constructor(protected readonly deps: ServiceDeps) {
    this.configSync = new ConfigSync({
      browser: deps.browser,
      repo: deps.repo,
      now: deps.now,
      id: deps.id,
      readConfig: async () => {
        const [settings, strategies] = await Promise.all([deps.repo.getSettings(), deps.repo.getStrategies()]);
        return { settings, strategies };
      },
      writeConfig: (config) => this.deps.repo.setConfig(config.settings, config.strategies),
      applyRuntime: (config) => this.applySyncedConfig(config.settings),
    });
  }

  private async applySyncedConfig(settings: Settings): Promise<void> {
    this.settingsRevision += 1;
    this.applyLocale(settings.language);
    await this.deps.browser.setIdleDetectionInterval(settings.idleThresholdMinutes * 60);
    if (!settings.lockCleanupEnabled) await this.deps.browser.clearAlarm(ALARM_LOCKED);
    await this.pruneHistory();
  }

  async getSyncStatus(): Promise<SyncStatus> {
    await this.bootstrap();
    await this.configSync.waitForIdle();
    return this.configSync.status();
  }

  async enableConfigSync(): Promise<SyncStatus> {
    await this.bootstrap();
    return this.configSync.enable();
  }

  async disableConfigSync(): Promise<SyncStatus> {
    await this.bootstrap();
    return this.configSync.disable();
  }

  async syncNow(): Promise<SyncStatus> {
    await this.bootstrap();
    return this.configSync.syncNow();
  }

  async resetConfigSync(): Promise<SyncStatus> {
    await this.bootstrap();
    return this.configSync.resetCloud();
  }

  scheduleConfigSync(delayMs?: number): void {
    this.configSync.schedule(delayMs);
  }

  private applyLocale(language: Language): void {
    if (language !== 'system') {
      setLocale(language);
      return;
    }
    // In an extension the service worker's navigator.languages is the same
    // source the UI uses, so "system" resolves identically in both places.
    // In Node/Vitest there is no chrome.i18n, and navigator defaults to en-US;
    // keep the current locale instead of shifting it to English.
    if (typeof chrome !== 'undefined' && chrome.i18n) {
      setLocale(resolveLocale('system', browserLanguages()));
    }
  }

  async bootstrap(): Promise<void> {
    if (!this.bootstrapPromise) {
      this.bootstrapPromise = this.doBootstrap().catch((error) => {
        this.bootstrapPromise = null;
        throw error;
      });
    }
    return this.bootstrapPromise;
  }

  protected async doBootstrap(): Promise<void> {
    const repo = this.deps.repo;
    const now = this.deps.now();
    const [
      { meta, settings: loadedSettings, strategies: loadedStrategies, cleanupRun, historyIndex, syncState },
      loadedSessionId,
    ] = await Promise.all([repo.getBootstrapData(), repo.getBrowserSessionId()]);
    let settings = loadedSettings;
    let strategies = loadedStrategies;
    let browserSessionId = loadedSessionId;
    const writes: Promise<void>[] = [];
    if (!meta) writes.push(repo.setMeta({ schemaVersion: SCHEMA_VERSION, installedAt: now }));

    this.applyLocale(settings.language);
    if (strategies.length === 0) {
      strategies = createPresetStrategies(now);
      writes.push(repo.setStrategies(strategies));
    }
    let settingsChanged = false;
    if (!strategies.some((strategy) => strategy.id === settings.activeStrategyId)) {
      const fallback = strategies.find((strategy) => strategy.id === 'preset:standard') ?? strategies[0];
      if (!fallback) throw new AppError('INTERNAL', t('errors.noUsableStrategy'));
      settings = { ...settings, activeStrategyId: fallback.id };
      settingsChanged = true;
    }

    const quickKept = settings.quickStrategyIds.filter((id) => strategies.some((strategy) => strategy.id === id));
    if (quickKept.length !== settings.quickStrategyIds.length) {
      settings = { ...settings, quickStrategyIds: quickKept };
      settingsChanged = true;
    }
    if (settingsChanged) writes.push(repo.setSettings(settings));
    if (!browserSessionId) {
      browserSessionId = this.deps.id();
      writes.push(repo.setBrowserSessionId(browserSessionId));
    }
    if (writes.length > 0) await Promise.all(writes);

    this.deps.browser.setIdleDetectionInterval(settings.idleThresholdMinutes * 60);
    const currentIndex = await this.convergePendingRunWith(cleanupRun, historyIndex, browserSessionId);
    await this.pruneHistoryWith(settings, currentIndex);
    await this.configSync.start({ settings, strategies }, syncState);
  }

  async getCapabilities(tabs?: chrome.tabs.Tab[]): Promise<Capabilities> {
    if (this.capabilities) return this.capabilities;
    this.capabilities = detectCapabilities({
      userAgent: this.deps.userAgent(),
      sampleTab: tabs?.[0],
      hasTabGroups: true,
      hasSessions: true,
    });
    return this.capabilities;
  }

  async getBrowserSessionId(): Promise<string> {
    const existing = await this.deps.repo.getBrowserSessionId();
    if (existing) return existing;
    const id = this.deps.id();
    await this.deps.repo.setBrowserSessionId(id);
    return id;
  }

  private async loadCleanupContext(): Promise<CleanupContext> {
    const [settings, strategies, tabs, windows, groups] = await Promise.all([
      this.deps.repo.getSettings(),
      this.deps.repo.getStrategies(),
      this.deps.browser.queryTabs(),
      this.deps.browser.getWindows(),
      this.deps.browser.getTabGroups(),
    ]);
    const caps = await this.getCapabilities(tabs);
    const managed = buildManagedFacts({ tabs, windows, groups, now: this.deps.now() });
    return { settings, strategies, caps, tabs, windows, groups, managed };
  }

  async previewCleanup(): Promise<CleanupPreview> {
    await this.bootstrap();
    const context = await this.loadCleanupContext();
    const active = requireStrategy(context.strategies, context.settings.activeStrategyId);
    this.assertUsable(active, context.caps);
    const plan = planCleanupWithFacts(
      {
        tabs: context.tabs,
        windows: context.windows,
        groups: context.groups,
        strategy: active,
        capabilities: context.caps,
        now: this.deps.now(),
        protectedPatterns: context.settings.protectedPatterns,
      },
      context.managed,
    );
    return cleanupPreview(plan, active);
  }

  async previewStrategy(strategy: Strategy): Promise<StrategyPreview> {
    await this.bootstrap();
    const [settings, tabs, windows, groups] = await Promise.all([
      this.deps.repo.getSettings(),
      this.deps.browser.queryTabs(),
      this.deps.browser.getWindows(),
      this.deps.browser.getTabGroups(),
    ]);
    const caps = await this.getCapabilities(tabs);
    const validation = validateStrategy(strategy, caps);
    if (!validation.valid) {
      throw new AppError(
        'INVALID_EXPRESSION',
        validation.issues[0] ? validationMessage(validation.issues[0]) : t('errors.invalidRule'),
      );
    }
    this.assertUsable(strategy, caps);
    const plan = planCleanup({
      tabs,
      windows,
      groups,
      strategy,
      capabilities: caps,
      now: this.deps.now(),
      protectedPatterns: settings.protectedPatterns,
    });
    return {
      ...cleanupPreview(plan, strategy),
      signature: await signatureOf(strategy.expression),
    };
  }

  private quickItems(context: CleanupContext): QuickStrategyItem[] {
    const { settings, strategies, caps } = context;
    const quick = strategies.filter(
      (strategy) => strategy.id !== settings.activeStrategyId && settings.quickStrategyIds.includes(strategy.id),
    );
    return quick.map((strategy) => {
      // validateExpr without capabilities: with them, validateStrategy reports
      // FACT_UNAVAILABLE and an unsupported rule would be mislabelled invalid.
      const status: QuickStrategyStatus = !validateExpr(strategy.expression).valid
        ? 'invalid'
        : unsupportedFacts(strategy.expression, caps).length > 0
          ? 'unsupported'
          : 'ready';
      const plan = planCleanupWithFacts(
        {
          tabs: context.tabs,
          windows: context.windows,
          groups: context.groups,
          strategy,
          capabilities: context.caps,
          now: this.deps.now(),
          protectedPatterns: context.settings.protectedPatterns,
        },
        context.managed,
      );
      return { strategyId: strategy.id, name: strategy.name, matched: plan.matched.length, status };
    });
  }

  async quickPreview(): Promise<QuickStrategyItem[]> {
    await this.bootstrap();
    const [settings, strategies] = await Promise.all([this.deps.repo.getSettings(), this.deps.repo.getStrategies()]);
    const hasQuick = strategies.some(
      (strategy) => strategy.id !== settings.activeStrategyId && settings.quickStrategyIds.includes(strategy.id),
    );
    if (!hasQuick) return [];
    const [tabs, windows, groups] = await Promise.all([
      this.deps.browser.queryTabs(),
      this.deps.browser.getWindows(),
      this.deps.browser.getTabGroups(),
    ]);
    const caps = await this.getCapabilities(tabs);
    const managed = buildManagedFacts({ tabs, windows, groups, now: this.deps.now() });
    return this.quickItems({ settings, strategies, caps, tabs, windows, groups, managed });
  }

  private tabListItems(context: CleanupContext, active: Strategy): TabListItem[] {
    const { settings, caps, managed } = context;
    const snapshot = managed;
    const disabled = unsupportedFacts(active.expression, caps).length > 0;
    const evaluate = disabled ? null : compileExpr(active.expression, caps);
    const matchProtected = compileProtection(settings.protectedPatterns);
    return snapshot.tabs.flatMap((tab) => {
      const fact = snapshot.facts.get(tab.id as number);
      if (!fact) return [];
      const evaluation = evaluate ? evaluate(fact) : { matched: false, trace: [] };
      const protectedBy = matchProtected(fact.url, fact.domain);
      return [{ tab, facts: fact, matched: evaluation.matched, trace: evaluation.trace, protectedBy }];
    });
  }

  async listTabs(): Promise<TabListItem[]> {
    await this.bootstrap();
    const context = await this.loadCleanupContext();
    const active = requireStrategy(context.strategies, context.settings.activeStrategyId);
    return this.tabListItems(context, active);
  }

  async tabsOverview(): Promise<TabsOverview> {
    await this.bootstrap();
    const context = await this.loadCleanupContext();
    const active = requireStrategy(context.strategies, context.settings.activeStrategyId);
    this.assertUsable(active, context.caps);
    const plan = planCleanupWithFacts(
      {
        tabs: context.tabs,
        windows: context.windows,
        groups: context.groups,
        strategy: active,
        capabilities: context.caps,
        now: this.deps.now(),
        protectedPatterns: context.settings.protectedPatterns,
      },
      context.managed,
    );
    return {
      items: this.tabListItems(context, active),
      preview: cleanupPreview(plan, active),
    };
  }

  async runCleanup(trigger: Trigger, strategyId?: string): Promise<CleanupResult> {
    await this.bootstrap();
    if (this.cleanupFinalize) await this.cleanupFinalize;
    if (this.running) throw new AppError('BUSY', t('errors.busy'));
    this.running = true;
    const runId = this.deps.id();
    const startedAt = this.deps.now();
    let lockAcquired = false;
    let backgroundFinalize = false;

    try {
      if (!(await this.acquireLock(runId))) throw new AppError('BUSY', t('errors.busy'));
      lockAcquired = true;
      const context = await this.loadCleanupContext();
      const { settings, strategies, caps, tabs, windows, groups } = context;
      const active = requireStrategy(strategies, settings.activeStrategyId);
      const strategy = strategyId === undefined ? active : requireStrategy(strategies, strategyId);
      this.assertUsable(strategy, caps);

      const plan = planCleanupWithFacts(
        {
          tabs,
          windows,
          groups,
          strategy,
          capabilities: caps,
          now: this.deps.now(),
          protectedPatterns: settings.protectedPatterns,
        },
        context.managed,
      );

      if (plan.matched.length === 0) {
        const result: CleanupResult = {
          runId,
          trigger,
          closed: 0,
          failed: 0,
          skipped: 0,
          durationMs: this.deps.now() - startedAt,
          recordIds: [],
          failures: [],
        };
        await this.deps.repo.setLastCleanup({
          at: startedAt,
          trigger,
          closed: 0,
          failed: 0,
          skipped: 0,
          durationMs: result.durationMs,
          recordIds: [],
        });
        return result;
      }

      const [browserSessionId, previousIndex] = await Promise.all([
        this.getBrowserSessionId(),
        this.deps.repo.getHistoryIndex(),
      ]);
      const records = buildClosedRecords(plan, {
        trigger,
        strategy,
        browserSessionId,
        now: this.deps.now(),
        ids: () => this.deps.id(),
      });
      const closedRecords = records.map((record) => ({ ...record, status: 'closed' as const }));
      const nextIndex = [...closedRecords.map(toSummary), ...previousIndex];
      const optimisticPruned =
        selectExpired(nextIndex, this.deps.now(), settings.historyRetentionDays, settings.historyMaxRecords).removedIds
          .length > 0;
      try {
        await this.deps.repo.beginCleanup({
          index: nextIndex,
          records: closedRecords,
          run: {
            id: runId,
            startedAt,
            trigger,
            strategyId: strategy.id,
            browserSessionId,
            drafts: records,
          },
        });
      } catch {
        await this.deps.repo.setHistoryIndex(previousIndex).catch(() => undefined);
        await this.deps.repo.deleteHistoryRecords(records.map((record) => record.id)).catch(() => undefined);
        await this.deps.repo.clearCleanupRun().catch(() => undefined);
        throw new AppError('STORAGE_FAILED', t('errors.storageFailedHistory'));
      }
      this.historyRevision += 1;
      const historyRevisionAtStart = this.historyRevision;
      const settingsRevisionAtStart = this.settingsRevision;

      const { successes, failedRecords, failures } = await closePlannedTabs(plan, records, this.deps.browser);

      const skipped = failures.filter((failure) => failure.reason === 'tab-changed').length;
      const failed = failures.length - skipped;
      const result: CleanupResult = {
        runId,
        trigger,
        closed: successes.length,
        failed,
        skipped,
        durationMs: this.deps.now() - startedAt,
        recordIds: successes.map((record) => record.id),
        failures,
      };
      const lastCleanup = {
        at: startedAt,
        trigger,
        closed: result.closed,
        failed: result.failed,
        skipped: result.skipped,
        durationMs: result.durationMs,
        recordIds: result.recordIds,
      };
      const canFinalizeInBackground =
        failures.length === 0 &&
        successes.length === records.length &&
        !optimisticPruned &&
        this.historyRevision === historyRevisionAtStart &&
        this.settingsRevision === settingsRevisionAtStart;
      if (canFinalizeInBackground) {
        this.cleanupFinalize = new Promise<void>((resolve) => {
          setTimeout(() => {
            void this.deps.repo
              .completeCleanup(lastCleanup)
              .catch((error) => {
                console.error('[tab-dormancy]', error);
              })
              .finally(resolve);
          }, 0);
        });
        backgroundFinalize = true;
        return result;
      }

      const successIds = new Set(successes.map((record) => record.id));
      const failedIds = new Set(failedRecords.map((record) => record.id));
      const historyChanged = this.historyRevision !== historyRevisionAtStart;
      const settingsChanged = this.settingsRevision !== settingsRevisionAtStart;
      let index = nextIndex;
      let latestSettings = settings;
      if (historyChanged || settingsChanged) {
        [index, latestSettings] = await Promise.all([this.deps.repo.getHistoryIndex(), this.deps.repo.getSettings()]);
      }
      const updated = index
        .filter((item) => !failedIds.has(item.id))
        .map((item) => (successIds.has(item.id) ? { ...item, status: 'closed' as const } : item));
      const { kept, removedIds } = selectExpired(
        updated,
        this.deps.now(),
        latestSettings.historyRetentionDays,
        latestSettings.historyMaxRecords,
      );
      const prunedIds = new Set(removedIds);
      await this.deps.repo.finishCleanup({
        index: kept,
        records: successes.filter((record) => !prunedIds.has(record.id)),
        removedRecordIds: [...new Set([...failedIds, ...removedIds])],
        lastCleanup,
      });
      this.historyRevision += 1;
      return result;
    } finally {
      this.running = false;
      if (lockAcquired && !backgroundFinalize) await this.deps.repo.clearCleanupLock();
    }
  }

  async convergePendingRun(): Promise<void> {
    const [run, index, sessionId] = await Promise.all([
      this.deps.repo.getCleanupRun(),
      this.deps.repo.getHistoryIndex(),
      this.deps.repo.getBrowserSessionId(),
    ]);
    await this.convergePendingRunWith(run, index, sessionId ?? '');
  }

  private async convergePendingRunWith(
    run: CleanupRun | null,
    index: ClosedTabSummary[],
    sessionId: string,
  ): Promise<ClosedTabSummary[]> {
    if (!run) return index;
    if (run.browserSessionId !== sessionId) {
      const ids = new Set(run.drafts.map((draft) => draft.id));
      await this.deps.repo.deleteHistoryRecords([...ids]);
      const next = index.filter((item) => !ids.has(item.id));
      await this.deps.repo.setHistoryIndex(next);
      await this.deps.repo.clearCleanupRun();
      this.historyRevision += 1;
      return next;
    }

    const tabs = await this.deps.browser.queryTabs();
    const openTabs = new Set(tabs.map((tab) => `${tab.windowId}:${tab.url ?? tab.pendingUrl ?? ''}`));
    const removed = new Set<string>();
    const closed = new Set<string>();
    for (const draft of run.drafts) {
      if (openTabs.has(`${draft.windowId}:${draft.url}`)) removed.add(draft.id);
      else closed.add(draft.id);
    }

    const indexIds = new Set(index.map((item) => item.id));
    const closedDrafts = run.drafts.filter((draft) => closed.has(draft.id) && indexIds.has(draft.id));
    const orphanIds = run.drafts
      .filter((draft) => closed.has(draft.id) && !indexIds.has(draft.id))
      .map((draft) => draft.id);
    await this.deps.repo.deleteHistoryRecords([...removed, ...orphanIds]);
    await this.deps.repo.setHistoryRecords(
      closedDrafts.map((draft) => ({ ...draft, status: 'closed' as const, recovered: true })),
    );
    const next = index
      .filter((item) => !removed.has(item.id))
      .map((item) => (closed.has(item.id) ? { ...item, status: 'closed' as const } : item));
    await this.deps.repo.setHistoryIndex(next);
    await this.deps.repo.clearCleanupRun();
    this.historyRevision += 1;
    return next;
  }

  async pruneHistory(): Promise<void> {
    await this.pruneHistoryWith(await this.deps.repo.getSettings());
  }

  private async pruneHistoryWith(settings: Settings, preloadedIndex?: ClosedTabSummary[]): Promise<void> {
    const index = preloadedIndex ?? (await this.deps.repo.getHistoryIndex());
    const { kept, removedIds } = selectExpired(
      index,
      this.deps.now(),
      settings.historyRetentionDays,
      settings.historyMaxRecords,
    );
    if (removedIds.length === 0) return;
    await this.deps.repo.deleteHistoryRecords(removedIds);
    await this.deps.repo.setHistoryIndex(kept);
    this.historyRevision += 1;
  }

  async queryHistory(query: HistoryQuery): Promise<HistoryQueryResult> {
    await this.bootstrap();
    const [settings, index] = await Promise.all([this.deps.repo.getSettings(), this.deps.repo.getHistoryIndex()]);
    const search = (query.query ?? '').trim().toLowerCase();
    const filtered = index.filter((item) => {
      if (item.status !== 'closed') return false;
      if (query.trigger && item.trigger !== query.trigger) return false;
      if (query.restored === true && item.restoredAt === null) return false;
      if (query.restored === false && item.restoredAt !== null) return false;
      if (!search) return true;
      return [item.url, item.title, item.domain].some((value) => value.toLowerCase().includes(search));
    });

    filtered.sort((a, b) => b.closedAt - a.closedAt);

    const pageSize = Math.max(1, Math.min(query.pageSize || 50, 200));
    const page = Math.max(1, query.page || 1);
    const start = (page - 1) * pageSize;
    const items = filtered.slice(start, start + pageSize);
    const needsHydration = items.some((item) => item.strategyId === undefined || item.strategyName === undefined);
    let hydrated = items;
    if (needsHydration) {
      // Index entries written by older versions may not carry strategy info; hydrate
      // it from the full records so the history rows can show a localized name.
      const records = await this.deps.repo.getHistoryRecords(items.map((item) => item.id));
      const recordsById = new Map(records.map((record) => [record.id, record]));
      hydrated = items.map((item) => {
        const record = recordsById.get(item.id);
        return record ? { ...item, strategyId: record.strategyId, strategyName: record.strategyName } : item;
      });
    }
    return {
      items: hydrated,
      total: filtered.length,
      page,
      pageSize,
      retention: {
        days: settings.historyRetentionDays,
        maxRecords: settings.historyMaxRecords,
      },
    };
  }

  async restoreHistory(ids: string[], options: RestoreOptions): Promise<RestoreResult> {
    await this.bootstrap();
    if (this.cleanupFinalize) await this.cleanupFinalize;
    const currentWindowPromise =
      options.mode === 'current-window'
        ? this.deps.browser.getLastFocusedWindow()
        : Promise.resolve<chrome.windows.Window | null>(null);
    const [records, previousIndex, currentWindow] = await Promise.all([
      this.deps.repo.getHistoryRecords(ids),
      this.deps.repo.getHistoryIndex(),
      currentWindowPromise,
    ]);
    if (records.length === 0) return { restored: 0, failed: [] };

    const restoredAt = this.deps.now();
    const requestedIds = new Set(records.map((item) => item.id));
    const optimisticIndex = markRestored(previousIndex, [...requestedIds], restoredAt);
    const optimisticRecords = records.map((item) => ({ ...item, restoredAt }));
    await this.deps.repo.saveHistory(optimisticIndex, optimisticRecords);
    this.historyRevision += 1;

    const currentWindowId = currentWindow?.id ?? 1;
    const groups = planRestore(records, options, currentWindowId);
    const restored = new Map<string, number>();
    const failed: RestoreResult['failed'] = [];
    for (const group of groups) {
      const result = await this.restoreGroup(group, options);
      for (const [id, tabId] of result.restored) restored.set(id, tabId);
      failed.push(...result.failed);
    }

    const restoredIds = [...restored.keys()];
    if (restoredIds.length !== records.length) {
      const index = await this.deps.repo.getHistoryIndex();
      const originalById = new Map(previousIndex.map((item) => [item.id, item]));
      const correctedIndex = index.map((item) => {
        if (restored.has(item.id)) return { ...item, restoredAt };
        if (requestedIds.has(item.id)) {
          const original = originalById.get(item.id);
          return { ...item, restoredAt: original?.restoredAt ?? null };
        }
        return item;
      });
      const correctedRecords = records.map((item) => ({
        ...item,
        restoredAt: restored.has(item.id) ? restoredAt : item.restoredAt,
      }));
      await this.deps.repo.saveHistory(correctedIndex, correctedRecords);
      this.historyRevision += 1;
    }
    return { restored: restoredIds.length, failed };
  }

  async deleteHistory(ids: string[]): Promise<void> {
    await this.bootstrap();
    if (this.cleanupFinalize) await this.cleanupFinalize;
    const index = await this.deps.repo.getHistoryIndex();
    const set = new Set(ids);
    await this.deps.repo.deleteHistoryRecords(ids);
    await this.deps.repo.setHistoryIndex(index.filter((item) => !set.has(item.id)));
    this.historyRevision += 1;
  }

  async clearHistory(): Promise<void> {
    await this.bootstrap();
    if (this.cleanupFinalize) await this.cleanupFinalize;
    const index = await this.deps.repo.getHistoryIndex();
    await this.deps.repo.deleteHistoryRecords(index.map((item) => item.id));
    await this.deps.repo.setHistoryIndex([]);
    this.historyRevision += 1;
  }

  private async restoreGroup(
    group: RestoreGroup,
    options: RestoreOptions,
  ): Promise<{ restored: Map<string, number>; failed: RestoreResult['failed'] }> {
    const restored = new Map<string, number>();
    const failed: RestoreResult['failed'] = [];
    let windowId: number | undefined = group.windowId === 'new' ? undefined : group.windowId;
    if (group.windowId === 'new') {
      const first = group.records[0];
      if (!first) return { restored, failed };
      try {
        const createData: chrome.windows.CreateData = isNewTabUrl(first.url)
          ? { focused: false }
          : { url: first.url, focused: false };
        const created = await this.deps.browser.createWindow(createData);
        windowId = created.id;
        const createdTabId = created.tabs?.[0]?.id;
        if (createdTabId !== undefined) restored.set(first.id, createdTabId);
      } catch (error) {
        failed.push({
          id: first.id,
          url: first.url,
          reason: error instanceof Error ? error.message : t('errors.createWindowFailed'),
        });
        return { restored, failed };
      }
    }

    const pending = group.records.filter((item) => !restored.has(item.id));
    const outcomes: Array<{ item: ClosedTabRecord; tab?: chrome.tabs.Tab; error?: unknown }> = new Array(
      pending.length,
    );
    await runWithConcurrency(
      pending.map((item, index) => ({ item, index })),
      LIMITS.restoreConcurrency,
      async ({ item, index }) => {
        try {
          const tab = await this.restoreOne(item, options, windowId);
          outcomes[index] = { item, tab };
        } catch (error) {
          outcomes[index] = { item, error };
        }
      },
    );
    for (const outcome of outcomes) {
      if (!outcome) continue;
      if (outcome.error) {
        failed.push({
          id: outcome.item.id,
          url: outcome.item.url,
          reason: outcome.error instanceof Error ? outcome.error.message : t('errors.restoreFailed'),
        });
      } else if (outcome.tab?.id !== undefined) {
        restored.set(outcome.item.id, outcome.tab.id);
      }
    }

    if (windowId === undefined) return { restored, failed };
    for (const tabGroup of group.groups) {
      const tabIds = tabGroup.records
        .map((item) => restored.get(item.id))
        .filter((id): id is number => typeof id === 'number');
      if (tabIds.length === 0) continue;
      try {
        const groupId = await this.deps.browser.groupTabs(tabIds, { windowId });
        const properties: chrome.tabGroups.UpdateProperties = {
          title: tabGroup.groupTitle,
          collapsed: tabGroup.groupCollapsed,
        };
        if (tabGroup.groupColor) properties.color = tabGroup.groupColor as chrome.tabGroups.ColorEnum;
        await this.deps.browser.updateTabGroup(groupId, properties);
      } catch (error) {
        failed.push({
          id: tabGroup.records[0]?.id ?? tabGroup.key,
          url: tabGroup.records[0]?.url ?? '',
          reason: error instanceof Error ? error.message : t('errors.rebuildGroupFailed'),
        });
      }
    }
    return { restored, failed };
  }

  private async restoreOne(
    record: ClosedTabRecord,
    options: RestoreOptions,
    windowId: number | undefined,
  ): Promise<chrome.tabs.Tab | undefined> {
    if (isNewTabUrl(record.url)) {
      return this.deps.browser.createTab({
        active: false,
        pinned: record.pinned,
        ...(windowId !== undefined ? { windowId } : {}),
      });
    }
    if (options.complete && options.mode === 'current-window' && record.sessionId) {
      try {
        const session = await this.deps.browser.restoreSession(record.sessionId);
        if (session.tab) return session.tab;
      } catch {}
    }
    return this.deps.browser.createTab({
      url: record.url,
      active: false,
      pinned: record.pinned,
      ...(windowId !== undefined ? { windowId } : {}),
    });
  }

  private async acquireLock(runId: string): Promise<boolean> {
    const existing = await this.deps.repo.getCleanupLock();
    if (existing && this.deps.now() - existing.startedAt < LIMITS.lockStaleMs) return false;
    await this.deps.repo.setCleanupLock({ runId, startedAt: this.deps.now() });
    return true;
  }

  protected async activeStrategy(): Promise<{
    settings: Settings;
    strategies: Strategy[];
    active: Strategy;
    caps: Capabilities;
  }> {
    const [settings, strategies] = await Promise.all([this.deps.repo.getSettings(), this.deps.repo.getStrategies()]);
    const active = requireStrategy(strategies, settings.activeStrategyId);
    const caps = await this.getCapabilities();
    return { settings, strategies, active, caps };
  }

  protected assertUsable(strategy: Strategy, caps: Capabilities): void {
    const missing = unsupportedFacts(strategy.expression, caps);
    if (missing.length > 0) {
      throw new AppError('UNSUPPORTED_FACT', t('errors.unsupportedFacts', { facts: missing.join(t('listSeparator')) }));
    }
  }

  private warningsFor(active: Strategy, caps: Capabilities): string[] {
    const warnings: string[] = [];
    const missing = unsupportedFacts(active.expression, caps);
    if (missing.length > 0) {
      warnings.push(t('warnings.unsupportedFactsPaused', { facts: missing.join(t('listSeparator')) }));
    }
    if (!active.builtin && active.lastPreviewHash === null) {
      warnings.push(t('warnings.previewRequired'));
    }
    return warnings;
  }

  async getState(): Promise<StateSnapshot> {
    await this.bootstrap();
    if (this.cleanupFinalize) await this.cleanupFinalize;
    const [{ active, caps, settings, strategies }, lastCleanup] = await Promise.all([
      this.activeStrategy(),
      this.deps.repo.getLastCleanup(),
    ]);
    return {
      settings,
      strategies,
      activeStrategy: active,
      lastCleanup,
      capabilities: caps,
      warnings: this.warningsFor(active, caps),
    };
  }

  async loadPopup(): Promise<PopupLoadResult> {
    await this.bootstrap();
    if (this.cleanupFinalize) await this.cleanupFinalize;
    const [context, lastCleanup] = await Promise.all([this.loadCleanupContext(), this.deps.repo.getLastCleanup()]);
    const active = requireStrategy(context.strategies, context.settings.activeStrategyId);
    const snapshot: StateSnapshot = {
      settings: context.settings,
      strategies: context.strategies,
      activeStrategy: active,
      lastCleanup,
      capabilities: context.caps,
      warnings: this.warningsFor(active, context.caps),
    };
    let preview: CleanupPreview | null = null;
    try {
      this.assertUsable(active, context.caps);
      const plan = planCleanupWithFacts(
        {
          tabs: context.tabs,
          windows: context.windows,
          groups: context.groups,
          strategy: active,
          capabilities: context.caps,
          now: this.deps.now(),
          protectedPatterns: context.settings.protectedPatterns,
        },
        context.managed,
      );
      preview = cleanupPreview(plan, active);
    } catch {
      preview = null;
    }
    let quick: QuickStrategyItem[] = [];
    try {
      quick = this.quickItems(context);
    } catch {
      quick = [];
    }
    return { snapshot, preview, quick };
  }

  async saveStrategy(input: Strategy, previewSignature?: string): Promise<Strategy> {
    await this.bootstrap();
    const caps = await this.getCapabilities();
    const validation = validateStrategy(input, caps);
    if (!validation.valid) {
      throw new AppError(
        'INVALID_EXPRESSION',
        validation.issues[0] ? validationMessage(validation.issues[0]) : t('errors.invalidRule'),
      );
    }

    const expected = await signatureOf(input.expression);
    return this.configSync.runLocalMutation(async () => {
      const strategies = await this.deps.repo.getStrategies();
      const existing = strategies.find((strategy) => strategy.id === input.id);
      if (existing?.builtin) throw new AppError('FORBIDDEN', t('errors.builtinImmutable'));

      const now = this.deps.now();
      const lastPreviewHash = previewSignature === expected ? expected : null;
      const strategy: Strategy = existing
        ? {
            ...existing,
            name: input.name.trim(),
            expression: input.expression,
            updatedAt: now,
            lastPreviewHash,
            lastPreviewAt: lastPreviewHash ? now : null,
          }
        : {
            id: this.deps.id(),
            name: input.name.trim(),
            builtin: false,
            expression: input.expression,
            createdAt: now,
            updatedAt: now,
            lastPreviewHash,
            lastPreviewAt: lastPreviewHash ? now : null,
          };

      const next = existing
        ? strategies.map((item) => (item.id === existing.id ? strategy : item))
        : [...strategies, strategy];
      await this.deps.repo.setStrategies(next);
      return strategy;
    });
  }

  async activateStrategy(id: string): Promise<void> {
    await this.bootstrap();
    await this.configSync.runLocalMutation(async () => {
      const strategies = await this.deps.repo.getStrategies();
      const strategy = requireStrategy(strategies, id);
      const caps = await this.getCapabilities();
      const validation = validateStrategy(strategy, caps);
      if (!validation.valid) {
        throw new AppError(
          'INVALID_EXPRESSION',
          validation.issues[0] ? validationMessage(validation.issues[0]) : t('errors.invalidRule'),
        );
      }
      this.assertUsable(strategy, caps);
      if (!strategy.builtin) {
        const expected = await signatureOf(strategy.expression);
        if (strategy.lastPreviewHash !== expected) {
          throw new AppError('PREVIEW_REQUIRED', t('errors.PREVIEW_REQUIRED'));
        }
      }
      const settings = await this.deps.repo.getSettings();
      await this.deps.repo.setSettings({ ...settings, activeStrategyId: id });
    });
  }

  async deleteStrategy(id: string): Promise<void> {
    await this.bootstrap();
    await this.configSync.runLocalMutation(async () => {
      const strategies = await this.deps.repo.getStrategies();
      const strategy = requireStrategy(strategies, id);
      if (strategy.builtin) throw new AppError('FORBIDDEN', t('errors.builtinUndeletable'));
      const settings = await this.deps.repo.getSettings();
      if (settings.activeStrategyId === id) throw new AppError('FORBIDDEN', t('errors.activeUndeletable'));
      if (strategies.length <= 1) throw new AppError('FORBIDDEN', t('errors.keepOneStrategy'));
      await this.deps.repo.setStrategies(strategies.filter((item) => item.id !== id));
      if (settings.quickStrategyIds.includes(id)) {
        await this.deps.repo.setSettings({
          ...settings,
          quickStrategyIds: settings.quickStrategyIds.filter((quickId) => quickId !== id),
        });
      }
    });
  }

  async setQuickStrategies(ids: string[]): Promise<string[]> {
    await this.bootstrap();
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || id.length === 0)) {
      throw new AppError('INVALID_SETTINGS', t('errors.INVALID_SETTINGS'));
    }
    return this.configSync.runLocalMutation(async () => {
      const settings = await this.deps.repo.getSettings();
      const strategies = await this.deps.repo.getStrategies();
      const known = new Set(strategies.map((strategy) => strategy.id));
      // The active strategy keeps its slot: it is hidden from the dashboard pill
      // and from the popup, so switching strategies away and back restores it.
      const next = [...new Set(ids)].filter((id) => known.has(id));
      // The limit governs additions only: removing items must stay possible even
      // when the stored list is longer than a freshly lowered limit.
      const adding = next.filter((id) => !settings.quickStrategyIds.includes(id));
      const selectable = next.filter((id) => id !== settings.activeStrategyId);
      if (adding.length > 0 && selectable.length > settings.quickCleanupLimit) {
        throw new AppError('INVALID_SETTINGS', t('errors.quickLimit', { max: settings.quickCleanupLimit }));
      }
      await this.deps.repo.setSettings({ ...settings, quickStrategyIds: next });
      return next;
    });
  }

  async exportConfig(): Promise<ConfigBundle> {
    await this.bootstrap();
    const settings = await this.deps.repo.getSettings();
    const strategies = await this.deps.repo.getStrategies();
    return createConfigBundle(settings, strategies, this.deps.now());
  }

  async importConfig(value: unknown): Promise<ConfigImportResult> {
    await this.bootstrap();
    const parsed = parseConfigBundle(value);
    if (!parsed.ok) throw new AppError('INVALID_CONFIG', configErrorMessage(parsed.issue));

    return this.configSync.runLocalMutation(async () => {
      const existing = await this.deps.repo.getStrategies();
      const builtins = existing.filter((strategy) => strategy.builtin);
      const idMap = new Map<string, string>();
      const ids = parsed.bundle.strategies.map((source) => {
        const id = this.deps.id();
        if (!idMap.has(source.id)) idMap.set(source.id, id);
        return id;
      });
      const signatures = await Promise.all(parsed.bundle.strategies.map((source) => signatureOf(source.expression)));
      const imported: Strategy[] = parsed.bundle.strategies.map((source, index) => {
        const signature = signatures[index] ?? '';
        const previewed = source.lastPreviewHash === signature;
        const updatedAt = this.deps.now();
        return {
          ...source,
          id: ids[index] ?? '',
          name: source.name.trim(),
          createdAt: source.createdAt,
          updatedAt,
          lastPreviewHash: previewed ? signature : null,
          lastPreviewAt: previewed ? (source.lastPreviewAt ?? updatedAt) : null,
        };
      });

      const strategies = [...builtins, ...imported];
      const requested = parsed.bundle.settings.activeStrategyId;
      const mapped = idMap.get(requested);
      const activeStrategyId =
        (mapped && strategies.some((strategy) => strategy.id === mapped) ? mapped : null) ??
        (strategies.some((strategy) => strategy.id === requested) ? requested : null) ??
        strategies.find((strategy) => strategy.id === 'preset:standard')?.id ??
        strategies[0]?.id;
      if (!activeStrategyId) throw new AppError('INTERNAL', t('errors.noUsableStrategy'));

      const nextSettings: Settings = {
        ...parsed.bundle.settings,
        activeStrategyId,
        quickStrategyIds: [...new Set(parsed.bundle.settings.quickStrategyIds.map((id) => idMap.get(id) ?? id))]
          .filter((id) => strategies.some((strategy) => strategy.id === id))
          .slice(0, LIMITS.maxQuickStrategies),
      };
      await this.deps.repo.setConfig(nextSettings, strategies);
      this.settingsRevision += 1;
      this.applyLocale(nextSettings.language);
      await this.deps.browser.setIdleDetectionInterval(nextSettings.idleThresholdMinutes * 60);
      if (!nextSettings.lockCleanupEnabled) await this.deps.browser.clearAlarm(ALARM_LOCKED);
      await this.pruneHistory();
      return { imported: imported.length, activeStrategyId };
    });
  }

  async updateSettings(patch: SettingsPatch): Promise<Settings> {
    await this.bootstrap();
    return this.configSync.runLocalMutation(async () => {
      const current = await this.deps.repo.getSettings();
      // quickStrategyIds is written only through quick.set; a runtime patch that
      // carries the field (the router does not validate shapes) must not pass it.
      const next: Settings = { ...current, ...patch, quickStrategyIds: current.quickStrategyIds };
      if (
        !Number.isInteger(next.idleThresholdMinutes) ||
        next.idleThresholdMinutes < SETTINGS_RANGES.idleThresholdMinutes.min ||
        next.idleThresholdMinutes > SETTINGS_RANGES.idleThresholdMinutes.max
      ) {
        throw new AppError('INVALID_SETTINGS', t('errors.invalidIdle'));
      }
      if (
        !Number.isInteger(next.lockDelayMinutes) ||
        next.lockDelayMinutes < SETTINGS_RANGES.lockDelayMinutes.min ||
        next.lockDelayMinutes > SETTINGS_RANGES.lockDelayMinutes.max
      ) {
        throw new AppError('INVALID_SETTINGS', t('errors.invalidLockDelay'));
      }
      if (
        !Number.isInteger(next.historyRetentionDays) ||
        next.historyRetentionDays < SETTINGS_RANGES.historyRetentionDays.min ||
        next.historyRetentionDays > SETTINGS_RANGES.historyRetentionDays.max
      ) {
        throw new AppError('INVALID_SETTINGS', t('errors.invalidRetention'));
      }
      if (typeof next.lockCleanupEnabled !== 'boolean') {
        throw new AppError('INVALID_SETTINGS', t('errors.invalidLockSettings'));
      }
      if (
        !Array.isArray(next.protectedPatterns) ||
        next.protectedPatterns.length > LIMITS.maxProtectedPatterns ||
        next.protectedPatterns.some((pattern) => typeof pattern !== 'string' || !isValidProtectedPattern(pattern))
      ) {
        throw new AppError('INVALID_SETTINGS', t('errors.INVALID_SETTINGS'));
      }
      next.protectedPatterns = normalizeProtectedPatterns(next.protectedPatterns);
      if (!isTheme(next.theme)) {
        throw new AppError('INVALID_SETTINGS', t('errors.invalidTheme'));
      }
      if (!isLanguage(next.language)) {
        throw new AppError('INVALID_SETTINGS', t('errors.invalidLanguage'));
      }
      if (
        !Number.isInteger(next.historyMaxRecords) ||
        next.historyMaxRecords < SETTINGS_RANGES.historyMaxRecords.min ||
        next.historyMaxRecords > SETTINGS_RANGES.historyMaxRecords.max
      ) {
        throw new AppError(
          'INVALID_SETTINGS',
          t('errors.invalidMaxRecords', { max: SETTINGS_RANGES.historyMaxRecords.max }),
        );
      }
      if (
        !Number.isInteger(next.quickCleanupLimit) ||
        next.quickCleanupLimit < SETTINGS_RANGES.quickCleanupLimit.min ||
        next.quickCleanupLimit > SETTINGS_RANGES.quickCleanupLimit.max
      ) {
        throw new AppError('INVALID_SETTINGS', t('errors.invalidQuickLimit'));
      }
      await this.deps.repo.setSettings(next);
      this.settingsRevision += 1;
      this.applyLocale(next.language);
      await this.deps.browser.setIdleDetectionInterval(next.idleThresholdMinutes * 60);
      if (!next.lockCleanupEnabled) await this.deps.browser.clearAlarm(ALARM_LOCKED);
      if (
        next.historyRetentionDays !== current.historyRetentionDays ||
        next.historyMaxRecords !== current.historyMaxRecords
      ) {
        await this.pruneHistory();
      }
      return next;
    });
  }

  async onLocked(): Promise<void> {
    await this.bootstrap();
    const settings = await this.deps.repo.getSettings();
    if (!settings.lockCleanupEnabled) return;
    if (settings.lockDelayMinutes <= 0) {
      await this.runCleanup('locked');
      return;
    }
    await this.deps.browser.createAlarm(ALARM_LOCKED, { delayInMinutes: settings.lockDelayMinutes });
  }

  async onActive(): Promise<void> {
    await this.deps.browser.clearAlarm(ALARM_LOCKED);
  }

  async onLockAlarm(): Promise<void> {
    const state = await this.deps.browser.queryIdleState(60);
    if (state === 'locked' || state === 'idle') {
      await this.runCleanup('locked');
    } else {
      await this.deps.browser.clearAlarm(ALARM_LOCKED);
    }
  }
}

type PlannedClose = {
  index: number;
  planned: PlannedTab;
  record: ClosedTabRecord;
};

type PlannedCloseOutcome =
  | { status: 'closed'; record: ClosedTabRecord }
  | { status: 'failed'; record: ClosedTabRecord; failure: CleanupResult['failures'][number] };

async function closePlannedTabs(
  plan: CleanupPlan,
  records: ClosedTabRecord[],
  browser: Browser,
): Promise<{
  successes: ClosedTabRecord[];
  failedRecords: ClosedTabRecord[];
  failures: CleanupResult['failures'];
}> {
  const candidates: PlannedClose[] = [];
  plan.matched.forEach((planned, index) => {
    const record = records[index];
    if (record) candidates.push({ index, planned, record });
  });
  const outcomes: Array<PlannedCloseOutcome | undefined> = plan.matched.map(() => undefined);
  const markClosed = (candidate: PlannedClose): void => {
    outcomes[candidate.index] = { status: 'closed', record: { ...candidate.record, status: 'closed' } };
  };
  const markFailed = (candidate: PlannedClose, reason: string): void => {
    outcomes[candidate.index] = {
      status: 'failed',
      record: candidate.record,
      failure: { tabId: candidate.planned.tabId, title: candidate.planned.title, reason },
    };
  };

  let pending = candidates;
  let snapshot: chrome.tabs.Tab[] | null = null;
  try {
    snapshot = await browser.queryTabs();
  } catch {
    snapshot = null;
  }

  if (snapshot) {
    const currentById = new Map<number, chrome.tabs.Tab>();
    for (const tab of snapshot) {
      if (typeof tab.id === 'number') currentById.set(tab.id, tab);
    }
    const valid: PlannedClose[] = [];
    for (const candidate of candidates) {
      const current = currentById.get(candidate.planned.tabId);
      if (!current) markClosed(candidate);
      else if (!revalidatePlannedTab(candidate.planned, current)) markFailed(candidate, 'tab-changed');
      else valid.push(candidate);
    }
    pending = valid;

    for (let attempt = 0; attempt < 2 && pending.length > 0; attempt += 1) {
      const batch = pending;
      try {
        await browser.removeTabs(batch.map((candidate) => candidate.planned.tabId));
        for (const candidate of batch) markClosed(candidate);
        pending = [];
        break;
      } catch {
        let currentTabs: chrome.tabs.Tab[] | null = null;
        try {
          currentTabs = await browser.queryTabs();
        } catch {
          currentTabs = null;
        }
        if (!currentTabs) break;
        const afterFailure = new Map<number, chrome.tabs.Tab>();
        for (const tab of currentTabs) {
          if (typeof tab.id === 'number') afterFailure.set(tab.id, tab);
        }
        const next: PlannedClose[] = [];
        for (const candidate of batch) {
          const current = afterFailure.get(candidate.planned.tabId);
          if (!current) markClosed(candidate);
          else if (!revalidatePlannedTab(candidate.planned, current)) markFailed(candidate, 'tab-changed');
          else next.push(candidate);
        }
        if (next.length >= batch.length) {
          pending = next;
          break;
        }
        pending = next;
      }
    }
  }

  if (pending.length > 0) {
    await runWithConcurrency(pending, LIMITS.cleanupConcurrency, async (candidate) => {
      const current = await browser.getTab(candidate.planned.tabId);
      if (current && !revalidatePlannedTab(candidate.planned, current)) {
        markFailed(candidate, 'tab-changed');
        return;
      }
      try {
        if (current) await browser.removeTab(candidate.planned.tabId);
        markClosed(candidate);
      } catch (error) {
        if (isNoSuchTabError(error)) markClosed(candidate);
        else markFailed(candidate, error instanceof Error ? error.message : 'unknown');
      }
    });
  }

  const successes: ClosedTabRecord[] = [];
  const failedRecords: ClosedTabRecord[] = [];
  const failures: CleanupResult['failures'] = [];
  for (const outcome of outcomes) {
    if (!outcome) continue;
    if (outcome.status === 'closed') {
      successes.push(outcome.record);
    } else {
      failedRecords.push(outcome.record);
      failures.push(outcome.failure);
    }
  }
  return { successes, failedRecords, failures };
}

function cleanupPreview(plan: CleanupPlan, strategy: Pick<Strategy, 'id' | 'name'>): CleanupPreview {
  return {
    matched: plan.matched.length,
    sample: plan.matched
      .slice(0, 5)
      .map((tab) => ({ tabId: tab.tabId, title: tab.title, url: tab.url, trace: tab.trace })),
    totalManagedTabs: plan.totalManagedTabs,
    protectedSkipped: plan.protectedSkipped,
    strategyId: strategy.id,
    strategyName: strategy.name,
  };
}

function isNoSuchTabError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /No tab with id|Invalid tab ID|No tab with/i.test(message);
}

function configErrorMessage(issue: ConfigIssue): string {
  switch (issue) {
    case 'UNSUPPORTED_VERSION':
      return t('errors.configVersion');
    case 'BAD_SETTINGS':
      return t('errors.configSettings');
    case 'BAD_STRATEGY':
      return t('errors.configStrategy');
    case 'TOO_MANY_STRATEGIES':
      return t('errors.configTooMany');
    default:
      return t('errors.configBadFormat');
  }
}
