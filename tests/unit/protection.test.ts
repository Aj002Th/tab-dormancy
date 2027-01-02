import { describe, expect, it } from 'vitest';
import { DEFAULT_PROTECTED_PATTERNS, LIMITS } from '../../src/shared/constants';
import {
  compileProtection,
  isValidProtectedPattern,
  matchProtection,
  normalizeProtectedPatterns,
} from '../../src/shared/protection';

describe('protection patterns', () => {
  it('matches domain entries and their subdomains but not lookalikes', () => {
    expect(matchProtection('https://company.com/a', 'company.com', ['company.com'])).toBe('company.com');
    expect(matchProtection('https://mail.company.com/a', 'mail.company.com', ['company.com'])).toBe('company.com');
    expect(matchProtection('https://evilcompany.com/a', 'evilcompany.com', ['company.com'])).toBeNull();
  });

  it('matches URL glob patterns case-insensitively', () => {
    expect(matchProtection('chrome://settings/profiles', 'settings', ['chrome://settings*'])).toBe(
      'chrome://settings*',
    );
    expect(matchProtection('https://a.bank.com/x', 'a.bank.com', ['*://*.bank.com/*'])).toBe('*://*.bank.com/*');
    expect(matchProtection('about:blank', 'blank', ['about:*'])).toBe('about:*');
    expect(matchProtection('blob:https://x/y', '', ['blob:*'])).toBe('blob:*');
  });

  it('protects default browser system pages but not new tab, web or file pages', () => {
    const protectedUrl = (url: string, domain: string) =>
      matchProtection(url, domain, DEFAULT_PROTECTED_PATTERNS) !== null;
    expect(protectedUrl('chrome://settings', 'settings')).toBe(true);
    expect(protectedUrl('chrome://extensions', 'extensions')).toBe(true);
    expect(protectedUrl('chrome-extension://abc/page', 'abc')).toBe(true);
    expect(protectedUrl('about:blank', 'blank')).toBe(true);
    expect(protectedUrl('blob:x', '')).toBe(true);
    expect(protectedUrl('chrome://newtab/', 'newtab')).toBe(false);
    expect(protectedUrl('edge://newtab/', 'newtab')).toBe(false);
    expect(protectedUrl('chrome-search://local-ntp/local-ntp.html', 'local-ntp')).toBe(false);
    expect(protectedUrl('https://example.com', 'example.com')).toBe(false);
    expect(protectedUrl('file:///tmp/a', '')).toBe(false);
  });

  it('validates patterns', () => {
    expect(isValidProtectedPattern('chrome://settings*')).toBe(true);
    expect(isValidProtectedPattern('company.com')).toBe(true);
    expect(isValidProtectedPattern('*.bank.com')).toBe(true);
    expect(isValidProtectedPattern('*://*.bank.com/*')).toBe(true);
    expect(isValidProtectedPattern('')).toBe(false);
    expect(isValidProtectedPattern('   ')).toBe(false);
    expect(isValidProtectedPattern('not a domain')).toBe(false);
    expect(isValidProtectedPattern('x'.repeat(LIMITS.maxStringLength + 1))).toBe(false);
  });

  it('normalizes patterns by trimming, dropping blanks and deduplicating', () => {
    expect(normalizeProtectedPatterns([' company.com ', '', 'Company.com', 'chrome://settings*', '  '])).toEqual([
      'company.com',
      'chrome://settings*',
    ]);
  });

  it('declares 25 default patterns and the 100 pattern limit', () => {
    expect(DEFAULT_PROTECTED_PATTERNS).toHaveLength(25);
    expect(LIMITS.maxProtectedPatterns).toBe(100);
  });

  it('compiles protection patterns once and preserves first-match text', () => {
    const patterns = [' company.com ', 'chrome://settings*', '*.bank.com', 'https://mail.company.com/*'];
    const match = compileProtection(patterns);
    expect(match('https://mail.company.com/a', 'mail.company.com')).toBe('company.com');
    expect(match('chrome://settings/profiles', 'settings')).toBe('chrome://settings*');
    expect(match('https://evil.test', 'evil.test')).toBeNull();
    expect(compileProtection(['not a domain'])('https://example.com', 'example.com')).toBeNull();
  });
});
