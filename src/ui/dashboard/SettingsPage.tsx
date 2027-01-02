import { useEffect, useRef, useState } from 'preact/hooks';
import { parseConfigBundle } from '../../core/config';
import { DEFAULT_SETTINGS, SETTINGS_RANGES, STORAGE_KEYS } from '../../shared/constants';
import { t } from '../../shared/i18n';
import type {
  ConfigBundle,
  ConfigImportResult,
  Language,
  Settings,
  StateSnapshot,
  SyncErrorCode,
  SyncStatus,
  Theme,
} from '../../shared/types';
import { messageOf, send } from '../api';
import { Banner } from '../components/Banner';
import { Button } from '../components/Button';
import { Select } from '../components/Select';
import { applyLanguage, useLocale } from '../i18n';
import { applyTheme } from '../theme';
import {
  changedSettingsPatch,
  isSettingsDirty,
  mergeBackgroundSettings,
  type SettingsErrors,
  type SettingsForm,
  toSettingsForm,
  validateSettingsForm,
} from './settings-form';
import { setSettingsDirty } from './unsaved';

type ConfirmAction = 'restore' | 'clear';
type StatusTone = 'idle' | 'saving' | 'error' | 'dirty' | 'info' | 'saved';

const FIELD_IDS: Record<keyof SettingsForm, string> = {
  idleThresholdMinutes: 'settings-idle',
  lockCleanupEnabled: 'settings-lock-enabled',
  lockDelayMinutes: 'settings-lock-delay',
  historyRetentionDays: 'settings-retention',
  historyMaxRecords: 'settings-max-records',
  quickCleanupLimit: 'settings-quick-limit',
  theme: 'settings-theme',
  language: 'settings-language',
  protectedPatterns: 'settings-protected-patterns',
};

function fieldId(field: keyof SettingsForm): string {
  return FIELD_IDS[field];
}

function focusField(field: keyof SettingsForm): void {
  requestAnimationFrame(() => document.getElementById(fieldId(field))?.focus());
}

function syncErrorText(code: SyncErrorCode): string {
  switch (code) {
    case 'UNSUPPORTED_VERSION':
      return t('settings.syncErrorUnsupported');
    case 'INCOMPLETE':
      return t('settings.syncErrorIncomplete');
    case 'INVALID_DATA':
      return t('settings.syncErrorInvalidData');
    case 'LOCAL_CORRUPT':
      return t('settings.syncErrorLocalCorrupt');
    case 'TOO_LARGE':
      return t('settings.syncErrorTooLarge');
    case 'ITEM_TOO_LARGE':
      return t('settings.syncErrorItemTooLarge');
    case 'RATE_LIMITED':
      return t('settings.syncErrorRateLimited');
    case 'FAILED':
      return t('settings.syncErrorFailed');
  }
}

function syncStatusText(status: SyncStatus | null, busy: boolean): string {
  if (busy) return t('settings.syncSyncing');
  if (!status) return '';
  if (status.state === 'error' && status.error) return syncErrorText(status.error);
  if (status.state === 'syncing') return t('settings.syncSyncing');
  if (!status.enabled) return t('settings.syncDisabled');
  if (status.state === 'pending') return t('settings.syncPending');
  if (status.lastSyncedAt !== null) {
    return t('settings.syncSyncedAt', { time: new Date(status.lastSyncedAt).toLocaleString() });
  }
  return t('settings.syncSynced');
}

function StatusIcon({ tone }: { tone: Exclude<StatusTone, 'idle'> }) {
  if (tone === 'saving') {
    return (
      <span class="settings-status-icon" aria-hidden="true">
        <span class="settings-status-spinner" />
      </span>
    );
  }

  return (
    <span class="settings-status-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        {tone === 'saved' ? (
          <path d="m8.5 12 2.5 2.5 4.5-5" stroke-linecap="round" stroke-linejoin="round" />
        ) : tone === 'info' ? (
          <>
            <path d="M12 11v5" stroke-linecap="round" />
            <path d="M12 8h.01" stroke-linecap="round" />
          </>
        ) : (
          <>
            <path d="M12 8v5" stroke-linecap="round" />
            <path d="M12 16h.01" stroke-linecap="round" />
          </>
        )}
      </svg>
    </span>
  );
}

export function SettingsPage() {
  useLocale();
  const [state, setState] = useState<StateSnapshot | null>(null);
  const [form, setForm] = useState<SettingsForm | null>(null);
  const [saved, setSaved] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: 'saved' | 'info' } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<SettingsErrors>({});
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [ioBusy, setIoBusy] = useState<'export' | 'import' | null>(null);
  const [pendingImport, setPendingImport] = useState<{ bundle: ConfigBundle; fileName: string } | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncTogglePending, setSyncTogglePending] = useState<boolean | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [pendingSyncReset, setPendingSyncReset] = useState(false);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const aliveRef = useRef(true);
  const silentRefreshRunning = useRef(false);
  const silentRefreshQueued = useRef(false);
  const liveState = useRef({
    ready: false,
    dirty: false,
    saving: false,
    syncBusy: false,
    ioBusy: false,
    pendingImport: false,
    form: null as SettingsForm | null,
    saved: null as Settings | null,
  });

  const dirty = form !== null && saved !== null && isSettingsDirty(form, saved);
  const atDefaults = form !== null && !isSettingsDirty(form, DEFAULT_SETTINGS);
  liveState.current = {
    ready: state !== null && form !== null && saved !== null,
    dirty,
    saving,
    syncBusy,
    ioBusy: ioBusy !== null,
    pendingImport: pendingImport !== null,
    form,
    saved,
  };

  function showNotice(text: string, tone: 'saved' | 'info' = 'saved') {
    setNotice({ text, tone });
  }

  async function load() {
    setLoading(true);
    setError(null);
    setNotice(null);
    setSyncError(null);
    setFieldErrors({});
    setConfirmAction(null);
    setPendingSyncReset(false);
    try {
      const [next, nextSync] = await Promise.all([
        send<StateSnapshot>({ type: 'state.get' }),
        send<SyncStatus>({ type: 'sync.status' }),
      ]);
      applyTheme(next.settings.theme);
      applyLanguage(next.settings.language);
      setState(next);
      setSaved(next.settings);
      setForm(toSettingsForm(next.settings));
      setSyncStatus(nextSync);
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setLoading(false);
    }
  }

  async function refreshFromStorage(): Promise<void> {
    if (silentRefreshRunning.current) {
      silentRefreshQueued.current = true;
      return;
    }
    silentRefreshRunning.current = true;
    try {
      const [next, nextSync] = await Promise.all([
        send<StateSnapshot>({ type: 'state.get' }),
        send<SyncStatus>({ type: 'sync.status' }),
      ]);
      if (!aliveRef.current) return;
      setSyncStatus(nextSync);
      const guard = liveState.current;
      if (!guard.ready || guard.saving || guard.syncBusy || guard.ioBusy || guard.pendingImport) return;
      setState(next);
      if (!guard.dirty) {
        applyTheme(next.settings.theme);
        applyLanguage(next.settings.language);
        setSaved(next.settings);
        setForm(toSettingsForm(next.settings));
      } else if (guard.form && guard.saved) {
        setSaved(next.settings);
        setForm(mergeBackgroundSettings(guard.form, guard.saved, next.settings));
      }
    } catch {
      // Keep the previous values when the background is unavailable.
    } finally {
      silentRefreshRunning.current = false;
      if (silentRefreshQueued.current && aliveRef.current) {
        silentRefreshQueued.current = false;
        void refreshFromStorage();
      } else {
        silentRefreshQueued.current = false;
      }
    }
  }

  useEffect(() => {
    aliveRef.current = true;
    void load();
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName !== 'sync' && areaName !== 'local') return;
      if (
        areaName === 'local' &&
        !changes[STORAGE_KEYS.settings] &&
        !changes[STORAGE_KEYS.strategies] &&
        !changes[STORAGE_KEYS.syncState]
      ) {
        return;
      }
      void refreshFromStorage();
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, []);

  useEffect(() => {
    setSettingsDirty(dirty);
    return () => setSettingsDirty(false);
  }, [dirty]);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  useEffect(() => {
    if (!confirmAction) return;
    requestAnimationFrame(() => document.getElementById('settings-confirm-action')?.focus());
  }, [confirmAction]);

  function updateForm(patch: Partial<SettingsForm>) {
    if (!form) return;
    setForm({ ...form, ...patch });
    setNotice(null);
    setError(null);
    const changed = Object.keys(patch) as Array<keyof SettingsForm>;
    setFieldErrors((current) => {
      if (!changed.some((key) => current[key])) return current;
      const next = { ...current };
      for (const key of changed) delete next[key];
      return next;
    });
  }

  function validateField(field: keyof SettingsForm) {
    if (!form) return;
    const result = validateSettingsForm(form);
    setFieldErrors((current) => {
      const next = { ...current };
      const message = result.errors[field];
      if (message) next[field] = message;
      else delete next[field];
      return next;
    });
  }

  async function save() {
    if (!form || saving || syncBusy) return;
    const result = validateSettingsForm(form);
    if (!result.patch) {
      const first = Object.keys(result.errors)[0] as keyof SettingsForm | undefined;
      setFieldErrors(result.errors);
      setError(first ? (result.errors[first] ?? t('errors.INVALID_SETTINGS')) : t('errors.INVALID_SETTINGS'));
      setNotice(null);
      if (first) focusField(first);
      return;
    }

    setSaving(true);
    setError(null);
    setNotice(null);
    setFieldErrors({});
    try {
      const next = await send<Settings>({
        type: 'settings.update',
        patch: saved ? changedSettingsPatch(result.patch, saved) : result.patch,
      });
      applyTheme(next.theme);
      applyLanguage(next.language);
      setSaved(next);
      setForm(toSettingsForm(next));
      showNotice(t('common.saved'));
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setSaving(false);
    }
  }

  function requestRestoreDefaults() {
    if (!form || !saved || saving) return;
    setConfirmAction('restore');
  }

  function applyRestoreDefaults() {
    if (!form || !saved || saving || syncBusy) return;
    const next = toSettingsForm(DEFAULT_SETTINGS);
    setForm(next);
    setFieldErrors({});
    setError(null);
    setConfirmAction(null);
    showNotice(isSettingsDirty(next, saved) ? t('settings.restoredPending') : t('settings.restoredDone'));
  }

  function discardChanges() {
    if (!saved || saving || syncBusy) return;
    setForm(toSettingsForm(saved));
    setFieldErrors({});
    setConfirmAction(null);
    applyTheme(saved.theme);
    setError(null);
    showNotice(t('common.discarded'), 'info');
  }

  function requestClearHistory() {
    if (saving) return;
    setConfirmAction('clear');
  }

  async function clearHistory() {
    setConfirmAction(null);
    try {
      await send({ type: 'history.clear' });
      showNotice(t('settings.historyCleared'));
      setError(null);
    } catch (error) {
      setError(messageOf(error));
      setNotice(null);
    }
  }

  async function exportConfig() {
    if (saving || ioBusy || dirty) return;
    setIoBusy('export');
    setError(null);
    setNotice(null);
    try {
      const bundle = await send<ConfigBundle>({ type: 'config.export' });
      const blob = new Blob([`${JSON.stringify(bundle, null, 2)}\n`], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `tab-dormancy-config-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      showNotice(t('settings.exported'), 'info');
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setIoBusy(null);
    }
  }

  async function selectImport(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    setError(null);
    setNotice(null);
    setPendingImport(null);
    try {
      const parsed = parseConfigBundle(JSON.parse(await file.text()));
      if (!parsed.ok) {
        setError(t('settings.importInvalid'));
        return;
      }
      setPendingImport({ bundle: parsed.bundle, fileName: file.name });
    } catch (error) {
      setError(error instanceof SyntaxError ? t('settings.importInvalid') : messageOf(error));
    }
  }

  async function confirmImport() {
    if (!pendingImport || ioBusy) return;
    setIoBusy('import');
    setError(null);
    setNotice(null);
    try {
      const result = await send<ConfigImportResult>({
        type: 'config.import',
        bundle: pendingImport.bundle,
      });
      setPendingImport(null);
      await load();
      showNotice(t('settings.imported', { count: result.imported }));
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setIoBusy(null);
    }
  }

  async function toggleSync(enabled: boolean) {
    if (syncBusy || dirty) return;
    setSyncTogglePending(enabled);
    setSyncBusy(true);
    setSyncError(null);
    setPendingSyncReset(false);
    try {
      const next = await send<SyncStatus>({ type: enabled ? 'sync.enable' : 'sync.disable' });
      setSyncStatus(next);
      if (enabled) await load();
    } catch (error) {
      setSyncError(messageOf(error));
    } finally {
      setSyncTogglePending(null);
      setSyncBusy(false);
    }
  }

  async function retrySync() {
    if (syncBusy || dirty) return;
    setSyncBusy(true);
    setSyncError(null);
    setPendingSyncReset(false);
    try {
      const next = await send<SyncStatus>({ type: 'sync.retry' });
      setSyncStatus(next);
      await load();
    } catch (error) {
      setSyncError(messageOf(error));
    } finally {
      setSyncBusy(false);
    }
  }

  async function confirmResetSync() {
    if (syncBusy || dirty) return;
    setSyncBusy(true);
    setSyncError(null);
    setPendingSyncReset(false);
    try {
      const next = await send<SyncStatus>({ type: 'sync.reset' });
      setSyncStatus(next);
      await load();
    } catch (error) {
      setSyncError(messageOf(error));
    } finally {
      setSyncBusy(false);
    }
  }

  if (!state || !form || !saved) {
    return (
      <section class="page settings-page">
        <header class="page-head">
          <div>
            <h2>{t('settings.title')}</h2>
            <p class="muted">{t('settings.subtitle')}</p>
          </div>
        </header>

        {error && <Banner tone="error">{error}</Banner>}
        {loading ? (
          <p class="muted">{t('settings.loading')}</p>
        ) : (
          <div class="row settings-actions">
            <Button onClick={() => void load()} data-testid="settings-retry">
              {t('app.retry')}
            </Button>
          </div>
        )}
      </section>
    );
  }

  const statusTone: StatusTone = saving ? 'saving' : error ? 'error' : notice ? notice.tone : dirty ? 'dirty' : 'idle';
  const statusText = saving
    ? t('common.saving')
    : error
      ? error
      : notice
        ? notice.text
        : dirty
          ? t('common.unsaved')
          : null;
  const syncText = syncStatusText(syncStatus, syncBusy);
  const showSyncRetry =
    syncStatus?.state === 'error' && syncStatus.error !== 'LOCAL_CORRUPT' && syncStatus.error !== 'UNSUPPORTED_VERSION';
  const showSyncReset =
    syncStatus?.state === 'error' && (syncStatus.error === 'INVALID_DATA' || syncStatus.error === 'INCOMPLETE');

  return (
    <section class="page settings-page">
      <header class="page-head">
        <div>
          <h2>{t('settings.title')}</h2>
          <p class="muted">{t('settings.subtitle')}</p>
        </div>
      </header>

      <fieldset class="settings-sections" disabled={saving || syncBusy}>
        <section class="settings-section">
          <div class="settings-section-head">
            <h3>{t('settings.appearance')}</h3>
            <p class="muted small">{t('settings.appearanceHelp')}</p>
          </div>
          <div class="settings-section-body">
            <div class="settings-fields">
              <label class="settings-field" for="settings-theme">
                <span>{t('settings.theme')}</span>
                <Select
                  id="settings-theme"
                  data-testid="settings-theme"
                  value={form.theme}
                  disabled={saving}
                  options={[
                    { value: 'system', label: t('settings.themeSystem') },
                    { value: 'light', label: t('settings.themeLight') },
                    { value: 'dark', label: t('settings.themeDark') },
                  ]}
                  onChange={(value) => updateForm({ theme: value as Theme })}
                />
                <span class="settings-help" id="settings-theme-help">
                  {t('settings.themeHelp')}
                </span>
              </label>
              <label class="settings-field" for="settings-language">
                <span>{t('language.label')}</span>
                <Select
                  id="settings-language"
                  data-testid="settings-language"
                  value={form.language}
                  disabled={saving}
                  options={[
                    { value: 'system', label: t('language.follow') },
                    { value: 'zh', label: t('language.zh') },
                    { value: 'en', label: t('language.en') },
                  ]}
                  onChange={(value) => updateForm({ language: value as Language })}
                />
                <span class="settings-help" id="settings-language-help">
                  {t('language.help')}
                </span>
              </label>
            </div>
          </div>
        </section>

        <section class="settings-section">
          <div class="settings-section-head">
            <h3>{t('settings.idle')}</h3>
            <p class="muted small">{t('settings.idleHelp')}</p>
          </div>
          <div class="settings-section-body">
            <label class="settings-field" for="settings-idle">
              <span>{t('settings.idleThreshold')}</span>
              <input
                id="settings-idle"
                class="input"
                type="number"
                min={SETTINGS_RANGES.idleThresholdMinutes.min}
                max={SETTINGS_RANGES.idleThresholdMinutes.max}
                value={form.idleThresholdMinutes}
                disabled={saving}
                data-testid="settings-idle"
                aria-invalid={fieldErrors.idleThresholdMinutes ? 'true' : undefined}
                aria-describedby={
                  fieldErrors.idleThresholdMinutes ? 'settings-idle-help settings-idle-error' : 'settings-idle-help'
                }
                onInput={(event) =>
                  updateForm({ idleThresholdMinutes: (event.currentTarget as HTMLInputElement).value })
                }
                onBlur={() => validateField('idleThresholdMinutes')}
              />
              <span class="settings-help" id="settings-idle-help">
                {t('settings.idleRange')}
              </span>
              {fieldErrors.idleThresholdMinutes && (
                <span class="field-error" id="settings-idle-error" role="alert">
                  {fieldErrors.idleThresholdMinutes}
                </span>
              )}
            </label>
          </div>
        </section>

        <section class="settings-section">
          <div class="settings-section-head">
            <h3>{t('settings.quickCleanup')}</h3>
            <p class="muted small">{t('settings.quickCleanupHelp')}</p>
          </div>
          <div class="settings-section-body">
            <label class="settings-field" for="settings-quick-limit">
              <span>{t('settings.quickCleanupLimit')}</span>
              <input
                id="settings-quick-limit"
                class="input"
                type="number"
                min={SETTINGS_RANGES.quickCleanupLimit.min}
                max={SETTINGS_RANGES.quickCleanupLimit.max}
                value={form.quickCleanupLimit}
                disabled={saving}
                data-testid="settings-quick-limit"
                aria-invalid={fieldErrors.quickCleanupLimit ? 'true' : undefined}
                aria-describedby={
                  fieldErrors.quickCleanupLimit
                    ? 'settings-quick-limit-help settings-quick-limit-error'
                    : 'settings-quick-limit-help'
                }
                onInput={(event) => updateForm({ quickCleanupLimit: (event.currentTarget as HTMLInputElement).value })}
                onBlur={() => validateField('quickCleanupLimit')}
              />
              <span class="settings-help" id="settings-quick-limit-help">
                {t('settings.quickCleanupRange')}
              </span>
              {fieldErrors.quickCleanupLimit && (
                <span class="field-error" id="settings-quick-limit-error" role="alert">
                  {fieldErrors.quickCleanupLimit}
                </span>
              )}
            </label>
          </div>
        </section>

        <section class="settings-section">
          <div class="settings-section-head">
            <h3>{t('settings.lock')}</h3>
            <p class="muted small">{t('settings.lockHelp')}</p>
          </div>
          <div class="settings-section-body">
            <label class="settings-toggle">
              <input
                id="settings-lock-enabled"
                type="checkbox"
                checked={form.lockCleanupEnabled}
                disabled={saving}
                data-testid="settings-lock-enabled"
                onChange={(event) =>
                  updateForm({ lockCleanupEnabled: (event.currentTarget as HTMLInputElement).checked })
                }
              />
              <span class="settings-toggle-text">
                <strong>{t('settings.lockEnabled')}</strong>
                <span class="muted small">{t('settings.lockEnabledHelp')}</span>
              </span>
            </label>
            <label class="settings-field" for="settings-lock-delay">
              <span>{t('settings.lockDelay')}</span>
              <input
                id="settings-lock-delay"
                class="input"
                type="number"
                min={SETTINGS_RANGES.lockDelayMinutes.min}
                max={SETTINGS_RANGES.lockDelayMinutes.max}
                disabled={saving || !form.lockCleanupEnabled}
                value={form.lockDelayMinutes}
                data-testid="settings-lock-delay"
                aria-invalid={fieldErrors.lockDelayMinutes ? 'true' : undefined}
                aria-describedby={
                  fieldErrors.lockDelayMinutes
                    ? 'settings-lock-delay-help settings-lock-delay-error'
                    : 'settings-lock-delay-help'
                }
                onInput={(event) => updateForm({ lockDelayMinutes: (event.currentTarget as HTMLInputElement).value })}
                onBlur={() => validateField('lockDelayMinutes')}
              />
              <span class="settings-help" id="settings-lock-delay-help">
                {t('settings.lockDelayHelp')}
              </span>
              {fieldErrors.lockDelayMinutes && (
                <span class="field-error" id="settings-lock-delay-error" role="alert">
                  {fieldErrors.lockDelayMinutes}
                </span>
              )}
            </label>
          </div>
        </section>

        <section class="settings-section">
          <div class="settings-section-head">
            <h3>{t('settings.protection')}</h3>
            <p class="muted small">{t('settings.protectionHelp')}</p>
          </div>
          <div class="settings-section-body">
            <div class="settings-field">
              <label class="settings-field-label" for="settings-protected-patterns">
                {t('settings.protectedPatterns')}
              </label>
              <textarea
                id="settings-protected-patterns"
                class="input protected-patterns"
                rows={10}
                value={form.protectedPatterns}
                disabled={saving}
                data-testid="settings-protected-patterns"
                aria-invalid={fieldErrors.protectedPatterns ? 'true' : undefined}
                aria-describedby={
                  fieldErrors.protectedPatterns
                    ? 'settings-protected-patterns-help settings-protected-patterns-error'
                    : 'settings-protected-patterns-help'
                }
                onInput={(event) =>
                  updateForm({ protectedPatterns: (event.currentTarget as HTMLTextAreaElement).value })
                }
                onBlur={() => validateField('protectedPatterns')}
              />
              <span class="settings-help" id="settings-protected-patterns-help">
                {t('settings.protectedPatternsHelp')}
              </span>
              {fieldErrors.protectedPatterns && (
                <span class="field-error" id="settings-protected-patterns-error" role="alert">
                  {fieldErrors.protectedPatterns}
                </span>
              )}
              <div class="row">
                <Button
                  disabled={saving}
                  data-testid="settings-protected-reset"
                  onClick={() => updateForm({ protectedPatterns: DEFAULT_SETTINGS.protectedPatterns.join('\n') })}
                >
                  {t('settings.protectedReset')}
                </Button>
              </div>
              <p class="muted small settings-always-note">{t('settings.protectionAlwaysNote')}</p>
            </div>
          </div>
        </section>

        <section class="settings-section">
          <div class="settings-section-head">
            <h3>{t('settings.history')}</h3>
            <p class="muted small">{t('settings.historyHelp')}</p>
          </div>
          <div class="settings-section-body">
            <div class="settings-fields">
              <label class="settings-field" for="settings-retention">
                <span>{t('settings.retentionDays')}</span>
                <input
                  id="settings-retention"
                  class="input"
                  type="number"
                  min={SETTINGS_RANGES.historyRetentionDays.min}
                  max={SETTINGS_RANGES.historyRetentionDays.max}
                  value={form.historyRetentionDays}
                  disabled={saving}
                  data-testid="settings-retention"
                  aria-invalid={fieldErrors.historyRetentionDays ? 'true' : undefined}
                  aria-describedby={
                    fieldErrors.historyRetentionDays
                      ? 'settings-retention-help settings-retention-error'
                      : 'settings-retention-help'
                  }
                  onInput={(event) =>
                    updateForm({ historyRetentionDays: (event.currentTarget as HTMLInputElement).value })
                  }
                  onBlur={() => validateField('historyRetentionDays')}
                />
                <span class="settings-help" id="settings-retention-help">
                  {t('settings.retentionDaysRange')}
                </span>
                {fieldErrors.historyRetentionDays && (
                  <span class="field-error" id="settings-retention-error" role="alert">
                    {fieldErrors.historyRetentionDays}
                  </span>
                )}
              </label>

              <label class="settings-field" for="settings-max-records">
                <span>{t('settings.maxRecords')}</span>
                <input
                  id="settings-max-records"
                  class="input"
                  type="number"
                  min={SETTINGS_RANGES.historyMaxRecords.min}
                  max={SETTINGS_RANGES.historyMaxRecords.max}
                  value={form.historyMaxRecords}
                  disabled={saving}
                  data-testid="settings-max-records"
                  aria-invalid={fieldErrors.historyMaxRecords ? 'true' : undefined}
                  aria-describedby={
                    fieldErrors.historyMaxRecords
                      ? 'settings-max-records-help settings-max-records-error'
                      : 'settings-max-records-help'
                  }
                  onInput={(event) =>
                    updateForm({ historyMaxRecords: (event.currentTarget as HTMLInputElement).value })
                  }
                  onBlur={() => validateField('historyMaxRecords')}
                />
                <span class="settings-help" id="settings-max-records-help">
                  {t('settings.maxRecordsRange', { max: SETTINGS_RANGES.historyMaxRecords.max })}
                </span>
                {fieldErrors.historyMaxRecords && (
                  <span class="field-error" id="settings-max-records-error" role="alert">
                    {fieldErrors.historyMaxRecords}
                  </span>
                )}
              </label>
            </div>
            <p class="settings-help">{t('settings.retentionHelp')}</p>

            <div class="settings-danger">
              <div>
                <h4>{t('settings.clearHistory')}</h4>
                <p class="muted small">{t('settings.clearHistoryHelp')}</p>
              </div>
              <Button variant="danger" onClick={requestClearHistory} data-testid="settings-clear-history">
                {t('settings.clearHistory')}
              </Button>
            </div>
          </div>
        </section>

        <section class="settings-section">
          <div class="settings-section-head">
            <h3>{t('settings.configuration')}</h3>
            <p class="muted small">{t('settings.configurationHelp')}</p>
          </div>
          <div class="settings-section-body">
            <p class="settings-help">{t('settings.configurationBody')}</p>
            <div class="row">
              <Button
                onClick={() => void exportConfig()}
                disabled={saving || ioBusy !== null || dirty}
                data-testid="settings-export"
              >
                {ioBusy === 'export' ? t('settings.exporting') : t('settings.export')}
              </Button>
              <Button
                onClick={() => fileInput.current?.click()}
                disabled={saving || ioBusy !== null || dirty}
                data-testid="settings-import"
              >
                {ioBusy === 'import' ? t('settings.importing') : t('settings.import')}
              </Button>
              <input
                ref={fileInput}
                type="file"
                accept="application/json,.json"
                class="sr-only"
                tabIndex={-1}
                onChange={(event) => void selectImport(event)}
                data-testid="settings-import-file"
              />
            </div>
            {dirty && <p class="settings-help">{t('settings.importSaveFirst')}</p>}
            {pendingImport && (
              <div class="settings-confirm" role="alert">
                <p>
                  {t('settings.importConfirm', {
                    file: pendingImport.fileName,
                    count: pendingImport.bundle.strategies.length,
                  })}
                </p>
                <div class="row">
                  <Button
                    variant="primary"
                    onClick={() => void confirmImport()}
                    disabled={ioBusy !== null}
                    data-testid="settings-import-confirm"
                  >
                    {t('settings.import')}
                  </Button>
                  <Button onClick={() => setPendingImport(null)} data-testid="settings-import-cancel">
                    {t('common.cancel')}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </section>

        <section class="settings-section">
          <div class="settings-section-head">
            <h3>{t('settings.sync')}</h3>
            <p class="muted small">{t('settings.syncHelp')}</p>
          </div>
          <div class="settings-section-body">
            <label class="settings-toggle">
              <input
                id="settings-sync-enabled"
                type="checkbox"
                checked={syncTogglePending ?? syncStatus?.enabled ?? false}
                disabled={loading || saving || syncBusy || dirty || ioBusy !== null || !syncStatus}
                data-testid="settings-sync-enabled"
                onChange={(event) => void toggleSync((event.currentTarget as HTMLInputElement).checked)}
              />
              <span class="settings-toggle-text">
                <strong>{t('settings.syncEnable')}</strong>
                <span class="muted small">{t('settings.syncEnableHelp')}</span>
              </span>
            </label>
            {dirty && <p class="settings-help">{t('settings.syncSaveFirst')}</p>}
            <p class="settings-help" aria-live="polite" data-testid="settings-sync-status">
              {syncText}
            </p>
            {syncError && (
              <p class="field-error" role="alert">
                {syncError}
              </p>
            )}
            <div class="row">
              {showSyncRetry && (
                <Button onClick={() => void retrySync()} disabled={syncBusy || dirty} data-testid="settings-sync-retry">
                  {t('settings.syncRetry')}
                </Button>
              )}
              {showSyncReset && (
                <Button
                  variant="danger"
                  onClick={() => setPendingSyncReset(true)}
                  disabled={syncBusy || pendingSyncReset || dirty}
                  data-testid="settings-sync-reset"
                >
                  {t('settings.syncReset')}
                </Button>
              )}
            </div>
            {pendingSyncReset && (
              <div class="settings-confirm" role="alert">
                <p>{t('settings.syncResetConfirm')}</p>
                <div class="row">
                  <Button
                    variant="danger"
                    onClick={() => void confirmResetSync()}
                    disabled={syncBusy || dirty}
                    data-testid="settings-sync-reset-confirm"
                  >
                    {t('settings.syncResetConfirmAction')}
                  </Button>
                  <Button
                    onClick={() => setPendingSyncReset(false)}
                    disabled={syncBusy}
                    data-testid="settings-sync-reset-cancel"
                  >
                    {t('common.cancel')}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </section>
      </fieldset>

      {confirmAction && (
        <div
          class="settings-confirm"
          role="alert"
          onKeyDown={(event) => {
            if (event.key === 'Escape') setConfirmAction(null);
          }}
        >
          <p>{confirmAction === 'clear' ? t('settings.clearHistoryConfirm') : t('settings.restoreConfirm')}</p>
          <div class="row">
            <Button
              id="settings-confirm-action"
              variant="danger"
              onClick={confirmAction === 'clear' ? () => void clearHistory() : applyRestoreDefaults}
              data-testid="settings-confirm-action"
            >
              {confirmAction === 'clear' ? t('settings.clearHistory') : t('common.restoreDefaults')}
            </Button>
            <Button onClick={() => setConfirmAction(null)} data-testid="settings-confirm-cancel">
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      )}

      <div class={`settings-savebar settings-savebar-${statusTone}`} data-testid="settings-savebar">
        <output
          class={`settings-status settings-status-${statusTone}`}
          aria-live="polite"
          data-testid="settings-status"
        >
          {statusText && statusTone !== 'idle' && <StatusIcon tone={statusTone} />}
          {statusText}
        </output>
        <div class="row">
          <Button
            onClick={requestRestoreDefaults}
            disabled={saving || syncBusy || atDefaults || confirmAction !== null}
            data-testid="settings-restore-defaults"
          >
            {t('common.restoreDefaults')}
          </Button>
          <Button
            onClick={discardChanges}
            disabled={!dirty || saving || syncBusy || confirmAction !== null}
            data-testid="settings-discard"
          >
            {t('common.discard')}
          </Button>
          <Button
            variant="primary"
            onClick={() => void save()}
            disabled={!dirty || saving || syncBusy || confirmAction !== null}
            data-testid="settings-save"
          >
            {saving ? t('common.saving') : t('settings.save')}
          </Button>
        </div>
      </div>
    </section>
  );
}
