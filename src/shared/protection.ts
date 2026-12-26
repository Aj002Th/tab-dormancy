import { LIMITS } from './constants';
import { domainMatches, globMatches, normalizeDomain } from './url';

type PatternKind = 'domain' | 'url';

function classifyProtectedPattern(pattern: string): PatternKind | null {
  const trimmed = pattern.trim();
  if (!trimmed) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return 'url';
  if (trimmed.includes('://') || trimmed.includes('/')) return 'url';
  if (trimmed.startsWith('*.') && !/[*?]/.test(trimmed.slice(2))) return 'domain';
  if (/[*?]/.test(trimmed)) return 'url';
  return 'domain';
}

export function isValidProtectedPattern(pattern: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed || trimmed.length > LIMITS.maxStringLength) return false;
  const kind = classifyProtectedPattern(trimmed);
  if (kind === 'domain') return normalizeDomain(trimmed) !== null;
  if (kind === 'url') {
    try {
      globMatches('', trimmed);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function normalizeProtectedPatterns(patterns: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of patterns) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

export function matchProtection(url: string, domain: string, patterns: readonly string[]): string | null {
  for (const raw of patterns) {
    const pattern = raw.trim();
    if (!pattern) continue;
    const kind = classifyProtectedPattern(pattern);
    if (kind === 'domain') {
      if (domainMatches(domain, pattern)) return pattern;
    } else if (kind === 'url') {
      if (globMatches(url, pattern)) return pattern;
    }
  }
  return null;
}
