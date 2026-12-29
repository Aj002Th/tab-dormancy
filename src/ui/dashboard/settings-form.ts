import { LIMITS } from '../../shared/constants';
import { t } from '../../shared/i18n';
import { isLanguage } from '../../shared/language';
import { isValidProtectedPattern, normalizeProtectedPatterns } from '../../shared/protection';
import { isTheme } from '../../shared/theme';
import type { Language, Settings, SettingsPatch, Theme } from '../../shared/types';

export type SettingsForm = {
  idleThresholdMinutes: string;
  lockCleanupEnabled: boolean;
  lockDelayMinutes: string;
  historyRetentionDays: string;
  historyMaxRecords: string;
  quickCleanupLimit: string;
  theme: Theme;
  language: Language;
  protectedPatterns: string;
};

export function toSettingsForm(settings: Settings): SettingsForm {
  return {
    idleThresholdMinutes: String(settings.idleThresholdMinutes),
    lockCleanupEnabled: settings.lockCleanupEnabled,
    lockDelayMinutes: String(settings.lockDelayMinutes),
    historyRetentionDays: String(settings.historyRetentionDays),
    historyMaxRecords: String(settings.historyMaxRecords),
    quickCleanupLimit: String(settings.quickCleanupLimit),
    theme: settings.theme,
    language: settings.language,
    protectedPatterns: settings.protectedPatterns.join('\n'),
  };
}

export type SettingsErrors = Partial<Record<keyof SettingsForm, string>>;

export type SettingsValidation = {
  patch: SettingsPatch | null;
  errors: SettingsErrors;
};

export function validateSettingsForm(form: SettingsForm): SettingsValidation {
  const errors: SettingsErrors = {};

  if (!isLanguage(form.language)) {
    errors.language = t('errors.invalidLanguage');
  }

  if (!isTheme(form.theme)) {
    errors.theme = t('errors.invalidTheme');
  }

  const idle = parseInteger(form.idleThresholdMinutes);
  if (idle === null || idle < 1 || idle > 1_440) {
    errors.idleThresholdMinutes = t('errors.invalidIdle');
  }

  const lockDelay = parseInteger(form.lockDelayMinutes);
  if (lockDelay === null || lockDelay < 0 || lockDelay > 1_440) {
    errors.lockDelayMinutes = t('errors.invalidLockDelay');
  }

  const retention = parseInteger(form.historyRetentionDays);
  if (retention === null || retention < 1 || retention > 365) {
    errors.historyRetentionDays = t('errors.invalidRetention');
  }

  const maxRecords = parseInteger(form.historyMaxRecords);
  if (maxRecords === null || maxRecords < 1 || maxRecords > LIMITS.maxHistory) {
    errors.historyMaxRecords = t('errors.invalidMaxRecords', { max: LIMITS.maxHistory });
  }

  const quickLimit = parseInteger(form.quickCleanupLimit);
  if (quickLimit === null || quickLimit < 1 || quickLimit > LIMITS.maxQuickStrategies) {
    errors.quickCleanupLimit = t('errors.invalidQuickLimit');
  }

  let protectedPatterns: string[] = [];
  let protectedError: string | null = null;
  const rawLines = form.protectedPatterns.split(/\r?\n/);
  for (let index = 0; index < rawLines.length; index += 1) {
    const line = rawLines[index]?.trim() ?? '';
    if (!line) continue;
    if (!isValidProtectedPattern(line)) {
      protectedError = t('errors.invalidProtectedPattern', { line: String(index + 1) });
      break;
    }
  }
  if (!protectedError) {
    protectedPatterns = normalizeProtectedPatterns(rawLines);
    if (protectedPatterns.length > LIMITS.maxProtectedPatterns) {
      protectedError = t('errors.tooManyProtectedPatterns', { max: LIMITS.maxProtectedPatterns });
    }
  }
  if (protectedError) errors.protectedPatterns = protectedError;

  if (
    Object.keys(errors).length > 0 ||
    idle === null ||
    lockDelay === null ||
    retention === null ||
    maxRecords === null ||
    quickLimit === null
  ) {
    return { patch: null, errors };
  }

  return {
    patch: {
      idleThresholdMinutes: idle,
      lockCleanupEnabled: form.lockCleanupEnabled,
      lockDelayMinutes: lockDelay,
      historyRetentionDays: retention,
      historyMaxRecords: maxRecords,
      quickCleanupLimit: quickLimit,
      theme: form.theme,
      language: form.language,
      protectedPatterns,
    },
    errors,
  };
}

export function mergeBackgroundSettings(
  form: SettingsForm,
  previousSaved: Settings,
  nextSaved: Settings,
): SettingsForm {
  const baseline = toSettingsForm(previousSaved);
  const updated = toSettingsForm(nextSaved);
  const merged = { ...form };
  for (const key of Object.keys(updated) as Array<keyof SettingsForm>) {
    if (form[key] === baseline[key]) {
      (merged as unknown as Record<string, unknown>)[key] = updated[key];
    }
  }
  return merged;
}

export function changedSettingsPatch(patch: SettingsPatch, saved: Settings): SettingsPatch {
  const changed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (JSON.stringify(value) !== JSON.stringify(saved[key as keyof Settings])) changed[key] = value;
  }
  return changed as SettingsPatch;
}

export function parseSettingsForm(form: SettingsForm): { patch: SettingsPatch } | { error: string } {
  const result = validateSettingsForm(form);
  if (!result.patch) {
    const first = Object.values(result.errors).find((message): message is string => Boolean(message));
    return { error: first ?? t('errors.INVALID_SETTINGS') };
  }
  return { patch: result.patch };
}

export function isSettingsDirty(form: SettingsForm, saved: Settings): boolean {
  const savedForm = toSettingsForm(saved);
  return (
    form.idleThresholdMinutes !== savedForm.idleThresholdMinutes ||
    form.lockCleanupEnabled !== savedForm.lockCleanupEnabled ||
    form.lockDelayMinutes !== savedForm.lockDelayMinutes ||
    form.historyRetentionDays !== savedForm.historyRetentionDays ||
    form.historyMaxRecords !== savedForm.historyMaxRecords ||
    form.quickCleanupLimit !== savedForm.quickCleanupLimit ||
    form.theme !== savedForm.theme ||
    form.language !== savedForm.language ||
    form.protectedPatterns !== savedForm.protectedPatterns
  );
}

function parseInteger(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) ? parsed : null;
}
