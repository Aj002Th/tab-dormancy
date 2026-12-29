import type { Strategy } from '../../shared/types';

export async function fingerprintStrategy(strategy: Strategy): Promise<string> {
  const data = new TextEncoder().encode(JSON.stringify(strategy));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
