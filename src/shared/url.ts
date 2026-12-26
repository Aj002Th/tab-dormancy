export function isNewTabUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if ((url.protocol === 'chrome:' || url.protocol === 'edge:') && url.hostname === 'newtab') return true;
    return url.protocol === 'chrome-search:' && url.hostname === 'local-ntp';
  } catch {
    return false;
  }
}

export function isLocalFileUrl(raw: string): boolean {
  try {
    return new URL(raw).protocol === 'file:';
  } catch {
    return false;
  }
}

export function domainOf(raw: string): string {
  try {
    const url = new URL(raw);
    return url.protocol === 'file:' ? '' : url.hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function normalizeDomain(input: string): string | null {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return null;
  const withoutWildcard = trimmed.replace(/^\*\./, '');
  try {
    const url = new URL(withoutWildcard.includes('://') ? withoutWildcard : `https://${withoutWildcard}`);
    return url.hostname || null;
  } catch {
    return null;
  }
}

export function domainMatches(domain: string, pattern: string): boolean {
  const normalized = normalizeDomain(pattern);
  if (!normalized) return false;
  const value = domain.trim().toLowerCase();
  return value === normalized || value.endsWith(`.${normalized}`);
}

export function globMatches(value: string, pattern: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i').test(value);
}
