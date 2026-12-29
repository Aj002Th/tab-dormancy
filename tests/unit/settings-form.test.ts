import { beforeAll, describe, expect, it } from 'vitest';
import { LIMITS } from '../../src/shared/constants';
import { setLocale } from '../../src/shared/i18n';
import type { Settings, SettingsPatch } from '../../src/shared/types';
import {
  changedSettingsPatch,
  isSettingsDirty,
  mergeBackgroundSettings,
  parseSettingsForm,
  type SettingsForm,
  toSettingsForm,
  validateSettingsForm,
} from '../../src/ui/dashboard/settings-form';

beforeAll(() => {
  setLocale('zh');
});

const saved: Settings = {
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
  protectedPatterns: ['example.com', 'chrome://settings*'],
};

function form(patch: Partial<SettingsForm> = {}): SettingsForm {
  return { ...toSettingsForm(saved), ...patch };
}

describe('settings form', () => {
  it('converts numeric settings into editable strings', () => {
    expect(toSettingsForm(saved)).toEqual({
      idleThresholdMinutes: '15',
      lockCleanupEnabled: true,
      lockDelayMinutes: '15',
      historyRetentionDays: '30',
      historyMaxRecords: '5000',
      quickCleanupLimit: '4',
      theme: 'system',
      language: 'system',
      protectedPatterns: 'example.com\nchrome://settings*',
    });
  });

  it('parses valid values into a settings patch', () => {
    expect(
      parseSettingsForm({
        idleThresholdMinutes: '30',
        lockCleanupEnabled: false,
        lockDelayMinutes: '0',
        historyRetentionDays: '7',
        historyMaxRecords: '120',
        quickCleanupLimit: '4',
        theme: 'dark',
        language: 'system',
        protectedPatterns: 'example.com\nchrome://settings*',
      }),
    ).toEqual({
      patch: {
        idleThresholdMinutes: 30,
        lockCleanupEnabled: false,
        lockDelayMinutes: 0,
        historyRetentionDays: 7,
        historyMaxRecords: 120,
        quickCleanupLimit: 4,
        theme: 'dark',
        language: 'system',
        protectedPatterns: ['example.com', 'chrome://settings*'],
      },
    });
  });

  it('trims, drops blanks and deduplicates protection patterns', () => {
    const parsed = parseSettingsForm(form({ protectedPatterns: ' company.com \n\nCompany.com\nchrome://settings* ' }));
    expect('patch' in parsed && parsed.patch.protectedPatterns).toEqual(['company.com', 'chrome://settings*']);
  });

  it('rejects invalid protection patterns with a line number', () => {
    expect(parseSettingsForm(form({ protectedPatterns: 'example.com\nnot a domain' }))).toEqual({
      error: '保护名单第 2 行无效',
    });
  });

  it('rejects more protection patterns than the limit', () => {
    const tooMany = Array.from({ length: LIMITS.maxProtectedPatterns + 1 }, (_, index) => `site${index}.com`).join(
      '\n',
    );
    expect(parseSettingsForm(form({ protectedPatterns: tooMany }))).toEqual({
      error: `保护名单最多 ${LIMITS.maxProtectedPatterns} 条`,
    });
  });

  it('rejects unsupported theme values', () => {
    expect(parseSettingsForm(form({ theme: 'sepia' as SettingsForm['theme'] }))).toEqual({
      error: '外观主题无效',
    });
  });

  it.each([
    ['empty idle threshold', { idleThresholdMinutes: '' }, '空闲阈值需为 1–1440 分钟'],
    ['zero idle threshold', { idleThresholdMinutes: '0' }, '空闲阈值需为 1–1440 分钟'],
    ['too large idle threshold', { idleThresholdMinutes: '1441' }, '空闲阈值需为 1–1440 分钟'],
    ['fractional idle threshold', { idleThresholdMinutes: '1.5' }, '空闲阈值需为 1–1440 分钟'],
    ['non-numeric idle threshold', { idleThresholdMinutes: 'abc' }, '空闲阈值需为 1–1440 分钟'],
    ['empty lock delay', { lockDelayMinutes: '' }, '锁屏延迟需为 0–1440 分钟'],
    ['negative lock delay', { lockDelayMinutes: '-1' }, '锁屏延迟需为 0–1440 分钟'],
    ['too large lock delay', { lockDelayMinutes: '1441' }, '锁屏延迟需为 0–1440 分钟'],
    ['empty retention', { historyRetentionDays: '' }, '历史保留需为 1–365 天'],
    ['zero retention', { historyRetentionDays: '0' }, '历史保留需为 1–365 天'],
    ['too large retention', { historyRetentionDays: '366' }, '历史保留需为 1–365 天'],
    ['empty max records', { historyMaxRecords: '' }, '历史保留条数需为 1–5000 条'],
    ['zero max records', { historyMaxRecords: '0' }, '历史保留条数需为 1–5000 条'],
    ['too large max records', { historyMaxRecords: '5001' }, '历史保留条数需为 1–5000 条'],
    ['fractional max records', { historyMaxRecords: '1.5' }, '历史保留条数需为 1–5000 条'],
    ['non-numeric max records', { historyMaxRecords: 'abc' }, '历史保留条数需为 1–5000 条'],
  ])('rejects %s', (_name, patch, message) => {
    expect(parseSettingsForm(form(patch))).toEqual({ error: message });
  });

  it('returns validation errors in the active language', () => {
    setLocale('en');
    try {
      expect(parseSettingsForm(form({ theme: 'sepia' as SettingsForm['theme'] }))).toEqual({
        error: 'Invalid appearance theme',
      });
      expect(parseSettingsForm(form({ idleThresholdMinutes: '' }))).toEqual({
        error: 'Idle threshold must be between 1 and 1440 minutes',
      });
      expect(parseSettingsForm(form({ historyMaxRecords: '5001' }))).toEqual({
        error: 'History must keep between 1 and 5000 records',
      });
      expect(parseSettingsForm(form({ language: 'fr' as SettingsForm['language'] }))).toEqual({
        error: 'Invalid interface language',
      });
      expect(parseSettingsForm(form({ protectedPatterns: 'not a domain' }))).toEqual({
        error: 'Invalid protection pattern on line 1',
      });
    } finally {
      setLocale('zh');
    }
  });

  it('returns errors for every invalid field at once', () => {
    const result = validateSettingsForm(
      form({
        idleThresholdMinutes: '',
        lockDelayMinutes: '-1',
        historyRetentionDays: '0',
        historyMaxRecords: '5001',
      }),
    );

    expect(result.patch).toBeNull();
    expect(Object.keys(result.errors)).toEqual([
      'idleThresholdMinutes',
      'lockDelayMinutes',
      'historyRetentionDays',
      'historyMaxRecords',
    ]);
  });

  it('returns a patch and no errors for a valid form', () => {
    const result = validateSettingsForm(form({ idleThresholdMinutes: '30' }));

    expect(result.errors).toEqual({});
    expect(result.patch?.idleThresholdMinutes).toBe(30);
  });

  it('detects changes to every editable setting', () => {
    expect(isSettingsDirty(form(), saved)).toBe(false);
    expect(isSettingsDirty(form({ idleThresholdMinutes: '16' }), saved)).toBe(true);
    expect(isSettingsDirty(form({ lockCleanupEnabled: false }), saved)).toBe(true);
    expect(isSettingsDirty(form({ lockDelayMinutes: '0' }), saved)).toBe(true);
    expect(isSettingsDirty(form({ historyRetentionDays: '7' }), saved)).toBe(true);
    expect(isSettingsDirty(form({ historyMaxRecords: '120' }), saved)).toBe(true);
    expect(isSettingsDirty(form({ theme: 'dark' }), saved)).toBe(true);
    expect(isSettingsDirty(form({ language: 'en' }), saved)).toBe(true);
    expect(isSettingsDirty(form({ protectedPatterns: 'example.com' }), saved)).toBe(true);
  });

  it('ignores the active strategy when comparing settings', () => {
    expect(isSettingsDirty(form(), { ...saved, activeStrategyId: 'preset:mild' })).toBe(false);
  });

  it('sends only fields changed from the saved settings', () => {
    const formValues = form({ idleThresholdMinutes: '30', theme: 'dark' });
    const parsed = parseSettingsForm(formValues);
    expect('patch' in parsed).toBe(true);
    if (!('patch' in parsed)) return;
    expect(changedSettingsPatch(parsed.patch, saved)).toEqual({
      idleThresholdMinutes: 30,
      theme: 'dark',
    });
    const untouched = parseSettingsForm(form());
    expect('patch' in untouched && changedSettingsPatch(untouched.patch, saved)).toEqual({});
    const protectionChange = parseSettingsForm(form({ protectedPatterns: 'example.com' }));
    expect('patch' in protectionChange && changedSettingsPatch(protectionChange.patch, saved)).toEqual({
      protectedPatterns: ['example.com'],
    });
  });

  it('merges background updates into untouched fields while preserving local edits', () => {
    const previousSaved: Settings = { ...saved, idleThresholdMinutes: 15, lockDelayMinutes: 15 };
    const nextSaved: Settings = {
      ...saved,
      idleThresholdMinutes: 43,
      lockDelayMinutes: 7,
      theme: 'dark',
    };
    const currentForm: SettingsForm = form({ idleThresholdMinutes: '99', theme: 'light' });
    const merged = mergeBackgroundSettings(currentForm, previousSaved, nextSaved);
    expect(merged).toMatchObject({
      idleThresholdMinutes: '99',
      lockDelayMinutes: '7',
      theme: 'light',
    });
    expect(merged.protectedPatterns).toBe(toSettingsForm(nextSaved).protectedPatterns);
  });

  it('includes language in the form and dirty check', () => {
    const parsed = parseSettingsForm(form({ language: 'en' }));
    expect('patch' in parsed && parsed.patch.language).toBe('en');
    expect(isSettingsDirty(form({ language: 'en' }), saved)).toBe(true);
  });

  it('rejects invalid language values', () => {
    expect(parseSettingsForm(form({ language: 'fr' as SettingsForm['language'] }))).toEqual({
      error: '界面语言无效',
    });
  });

  it('keeps the quick cleanup list out of SettingsPatch', () => {
    const patch: SettingsPatch = { idleThresholdMinutes: 30 };
    // @ts-expect-error quickStrategyIds is written through quick.set only
    const invalid: SettingsPatch = { quickStrategyIds: [] };
    expect(patch).toBeTruthy();
    expect(invalid).toBeTruthy();
  });

  it('validates the quick cleanup limit between 1 and 8', () => {
    expect(validateSettingsForm(form({ quickCleanupLimit: '2' })).patch?.quickCleanupLimit).toBe(2);
    expect(validateSettingsForm(form({ quickCleanupLimit: '0' })).errors.quickCleanupLimit).toBeTruthy();
    expect(validateSettingsForm(form({ quickCleanupLimit: '9' })).errors.quickCleanupLimit).toBeTruthy();
  });
});
