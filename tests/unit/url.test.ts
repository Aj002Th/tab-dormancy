import { describe, expect, it } from 'vitest';
import {
  domainMatches,
  domainOf,
  globMatches,
  isLocalFileUrl,
  isNewTabUrl,
  normalizeDomain,
  urlFacts,
} from '../../src/shared/url';

describe('url helpers', () => {
  it('extracts hostnames and rejects non-http schemes for domain rules', () => {
    expect(domainOf('https://mail.google.com/mail/u/0')).toBe('mail.google.com');
    expect(domainOf('file:///tmp/a.html')).toBe('');
    expect(domainOf('not a url')).toBe('');
  });

  it('recognizes browser new tab pages without about:blank', () => {
    expect(isNewTabUrl('chrome://newtab/')).toBe(true);
    expect(isNewTabUrl('chrome://newtab')).toBe(true);
    expect(isNewTabUrl('edge://newtab/')).toBe(true);
    expect(isNewTabUrl('chrome-search://local-ntp/local-ntp.html')).toBe(true);
    expect(isNewTabUrl('about:blank')).toBe(false);
    expect(isNewTabUrl('chrome://settings')).toBe(false);
    expect(isNewTabUrl('not a url')).toBe(false);
  });

  it('recognizes local file urls', () => {
    expect(isLocalFileUrl('file:///tmp/a.html')).toBe(true);
    expect(isLocalFileUrl('https://example.com')).toBe(false);
    expect(isLocalFileUrl('not a url')).toBe(false);
  });

  it('matches a domain and its subdomains but not lookalikes', () => {
    expect(domainMatches('mail.google.com', 'google.com')).toBe(true);
    expect(domainMatches('google.com', 'google.com')).toBe(true);
    expect(domainMatches('evilgoogle.com', 'google.com')).toBe(false);
    expect(domainMatches('google.com.evil.test', 'google.com')).toBe(false);
  });

  it('normalizes domain list entries', () => {
    expect(normalizeDomain(' HTTPS://Mail.Google.com/path ')).toBe('mail.google.com');
    expect(normalizeDomain('*.google.com')).toBe('google.com');
    expect(normalizeDomain('not a domain')).toBeNull();
  });

  it('matches globs with only * and ? meta characters', () => {
    expect(globMatches('https://a.com/x?y=1', '*://a.com/*')).toBe(true);
    expect(globMatches('https://a.com/x', 'https://?.com/*')).toBe(true);
    expect(globMatches('https://a.com/x', 'https://b.com/*')).toBe(false);
    expect(globMatches('a.b', 'a.b')).toBe(true);
  });

  it('derives domain, new tab and local file facts from one parse', () => {
    expect(urlFacts('https://Mail.Example.com/a')).toEqual({
      domain: 'mail.example.com',
      newTabPage: false,
      localFilePage: false,
    });
    expect(urlFacts('chrome://newtab/')).toEqual({ domain: 'newtab', newTabPage: true, localFilePage: false });
    expect(urlFacts('edge://newtab')).toEqual({ domain: 'newtab', newTabPage: true, localFilePage: false });
    expect(urlFacts('chrome-search://local-ntp/local-ntp.html')).toEqual({
      domain: 'local-ntp',
      newTabPage: true,
      localFilePage: false,
    });
    expect(urlFacts('file:///tmp/report.html')).toEqual({ domain: '', newTabPage: false, localFilePage: true });
    expect(urlFacts('not a url')).toEqual({ domain: '', newTabPage: false, localFilePage: false });
  });
});
