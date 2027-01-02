import { LIMITS } from './constants';
import { globToRegExp, normalizeDomain } from './url';

type PatternKind = 'domain' | 'url';

export type ProtectionMatcher = (url: string, domain: string) => string | null;

type CompiledPattern =
  | { pattern: string; kind: 'domain'; domain: string | null }
  | { pattern: string; kind: 'url'; glob: RegExp };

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
      globToRegExp(trimmed);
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

export function compileProtection(patterns: readonly string[]): ProtectionMatcher {
  const compiled: CompiledPattern[] = [];
  for (const raw of patterns) {
    const pattern = raw.trim();
    if (!pattern) continue;
    const kind = classifyProtectedPattern(pattern);
    if (kind === 'domain') {
      compiled.push({ pattern, kind, domain: normalizeDomain(pattern) });
    } else if (kind === 'url') {
      compiled.push({ pattern, kind, glob: globToRegExp(pattern) });
    }
  }

  return (url, domain) => {
    const value = domain.trim().toLowerCase();
    for (const entry of compiled) {
      if (entry.kind === 'domain') {
        if (entry.domain && (value === entry.domain || value.endsWith(`.${entry.domain}`))) return entry.pattern;
      } else if (entry.glob.test(url)) {
        return entry.pattern;
      }
    }
    return null;
  };
}

export function matchProtection(url: string, domain: string, patterns: readonly string[]): string | null {
  return compileProtection(patterns)(url, domain);
}
