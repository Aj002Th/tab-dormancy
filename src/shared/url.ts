export type UrlFacts = {
  domain: string;
  newTabPage: boolean;
  localFilePage: boolean;
};

export function urlFacts(raw: string): UrlFacts {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { domain: '', newTabPage: false, localFilePage: false };
  }
  const localFilePage = url.protocol === 'file:';
  return {
    domain: localFilePage ? '' : url.hostname.toLowerCase(),
    newTabPage:
      ((url.protocol === 'chrome:' || url.protocol === 'edge:') && url.hostname === 'newtab') ||
      (url.protocol === 'chrome-search:' && url.hostname === 'local-ntp'),
    localFilePage,
  };
}

export function isNewTabUrl(raw: string): boolean {
  return urlFacts(raw).newTabPage;
}

export function isLocalFileUrl(raw: string): boolean {
  return urlFacts(raw).localFilePage;
}

export function domainOf(raw: string): string {
  return urlFacts(raw).domain;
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

export function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
}

export function globMatches(value: string, pattern: string): boolean {
  return globToRegExp(pattern).test(value);
}
