export type ChromeServiceAccount = {
  type?: string;
  client_email: string;
  private_key: string;
};

export function parseServiceAccount(raw: string): ChromeServiceAccount;

export function createServiceAccountJwt(serviceAccount: ChromeServiceAccount, options?: { now?: () => number }): string;

export function getAccessToken(options: {
  serviceAccount: ChromeServiceAccount;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  now?: () => number;
}): Promise<string>;

export function publishChromeUpdate(options: {
  publisherId: string;
  extensionId: string;
  serviceAccount: ChromeServiceAccount;
  zip: Uint8Array;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
  intervalMs?: number;
}): Promise<{
  name?: string;
  itemId?: string;
  state?: string;
  warningInfo?: { warnings?: Array<{ reason?: string; description?: string }> };
}>;
