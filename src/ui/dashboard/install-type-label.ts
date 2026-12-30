import type { InstallType } from '../../platform/install-info';
import { getLocale, type MessageKey, translate } from '../../shared/i18n';
import type { Locale } from '../../shared/types';

const INSTALL_TYPE_KEYS: Record<InstallType, MessageKey> = {
  development: 'diagnostics.installType.development',
  normal: 'diagnostics.installType.normal',
  sideload: 'diagnostics.installType.sideload',
  admin: 'diagnostics.installType.admin',
  other: 'diagnostics.installType.other',
  unknown: 'diagnostics.installType.unknown',
};

export function installTypeLabel(type: InstallType, locale: Locale = getLocale()): string {
  return translate(locale, INSTALL_TYPE_KEYS[type]);
}
