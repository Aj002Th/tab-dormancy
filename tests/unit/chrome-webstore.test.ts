import { execFile } from 'node:child_process';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { createServiceAccountJwt, parseServiceAccount, publishChromeUpdate } from '../../scripts/chrome-webstore.mjs';

const execFileAsync = promisify(execFile);
const publishScript = fileURLToPath(new URL('../../scripts/publish-chrome.mjs', import.meta.url));
const publisherId = '0123456789abcdef0123456789abcdef';
const extensionId = 'abcdefghijklmnopabcdefghijklmnop';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const serviceAccount = {
  type: 'service_account',
  client_email: 'tab-dormancy-ci@example.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
};

type Call = { url: string; init: RequestInit };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Chrome Web Store publish client', () => {
  it('parses a service account key and rejects invalid input', () => {
    expect(parseServiceAccount(JSON.stringify(serviceAccount))).toMatchObject({
      type: 'service_account',
      client_email: serviceAccount.client_email,
    });
    expect(() => parseServiceAccount('')).toThrow(/empty/);
    expect(() => parseServiceAccount('{')).toThrow(/valid JSON/);
    expect(() => parseServiceAccount(JSON.stringify({ type: 'authorized_user' }))).toThrow(/service account key/);
  });

  it('creates a signed RS256 JWT with the Chrome Web Store scope', () => {
    const jwt = createServiceAccountJwt(serviceAccount, { now: () => 1_700_000_000_000 });
    const [header, payload, signature] = jwt.split('.');
    expect(header).toBeDefined();
    expect(payload).toBeDefined();
    expect(signature).toBeDefined();
    const decodedHeader = JSON.parse(Buffer.from(header ?? '', 'base64url').toString());
    const decodedPayload = JSON.parse(Buffer.from(payload ?? '', 'base64url').toString());
    expect(decodedHeader).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(decodedPayload).toMatchObject({
      iss: serviceAccount.client_email,
      scope: 'https://www.googleapis.com/auth/chromewebstore',
      aud: 'https://oauth2.googleapis.com/token',
      iat: 1_700_000_000,
      exp: 1_700_003_600,
    });

    const verifier = createVerify('RSA-SHA256');
    verifier.update(`${header}.${payload}`);
    verifier.end();
    expect(verifier.verify(publicKey, Buffer.from(signature ?? '', 'base64url'))).toBe(true);
  });

  it('uploads the package and publishes it after exchanging a token', async () => {
    const calls: Call[] = [];
    const fetchImpl = async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      if (url === 'https://oauth2.googleapis.com/token') {
        return jsonResponse({ access_token: 'token-1', expires_in: 3600 });
      }
      if (url.endsWith(':upload')) {
        return jsonResponse({ uploadState: 'SUCCEEDED', crxVersion: '0.3.0', itemId: extensionId });
      }
      if (url.endsWith(':publish')) {
        return jsonResponse({
          state: 'PENDING_REVIEW',
          itemId: extensionId,
          warningInfo: { warnings: [] },
        });
      }
      throw new Error(`unexpected request: ${url}`);
    };

    const result = await publishChromeUpdate({
      publisherId,
      extensionId,
      serviceAccount,
      zip: new Uint8Array([1, 2, 3]),
      fetch: fetchImpl,
      now: () => 1_700_000_000_000,
    });

    expect(result).toMatchObject({ state: 'PENDING_REVIEW', itemId: extensionId });
    expect(calls.map((call) => call.url)).toEqual([
      'https://oauth2.googleapis.com/token',
      `https://chromewebstore.googleapis.com/upload/v2/publishers/${publisherId}/items/${extensionId}:upload`,
      `https://chromewebstore.googleapis.com/v2/publishers/${publisherId}/items/${extensionId}:publish`,
    ]);

    const tokenCall = calls[0];
    expect(tokenCall?.init.method).toBe('POST');
    expect(new Headers(tokenCall?.init.headers).get('Content-Type')).toBe('application/x-www-form-urlencoded');
    const tokenBody = new URLSearchParams(String(tokenCall?.init.body));
    expect(tokenBody.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    expect(tokenBody.get('assertion')?.split('.')).toHaveLength(3);

    const upload = calls[1]?.init;
    expect(upload?.method).toBe('POST');
    expect(new Headers(upload?.headers).get('Authorization')).toBe('Bearer token-1');
    expect(new Headers(upload?.headers).get('Content-Type')).toBe('application/zip');
    expect(upload?.body).toEqual(new Uint8Array([1, 2, 3]));

    const publish = calls[2]?.init;
    expect(publish?.method).toBe('POST');
    expect(new Headers(publish?.headers).get('Authorization')).toBe('Bearer token-1');
    expect(publish?.body).toBe(JSON.stringify({}));
  });

  it('polls fetchStatus while the upload is in progress', async () => {
    const calls: string[] = [];
    const states = ['IN_PROGRESS', 'SUCCEEDED'];
    const fetchImpl = async (url: string) => {
      calls.push(url);
      if (url === 'https://oauth2.googleapis.com/token') return jsonResponse({ access_token: 'token-1' });
      if (url.endsWith(':upload')) return jsonResponse({ uploadState: 'IN_PROGRESS' });
      if (url.endsWith(':fetchStatus')) return jsonResponse({ lastAsyncUploadState: states.shift() });
      if (url.endsWith(':publish')) return jsonResponse({ state: 'PENDING_REVIEW', itemId: extensionId });
      throw new Error(`unexpected request: ${url}`);
    };

    await publishChromeUpdate({
      publisherId,
      extensionId,
      serviceAccount,
      zip: new Uint8Array([1]),
      fetch: fetchImpl,
      sleep: async () => {},
      now: () => 0,
      timeoutMs: 1,
      intervalMs: 0,
    });

    expect(calls).toEqual([
      'https://oauth2.googleapis.com/token',
      `https://chromewebstore.googleapis.com/upload/v2/publishers/${publisherId}/items/${extensionId}:upload`,
      `https://chromewebstore.googleapis.com/v2/publishers/${publisherId}/items/${extensionId}:fetchStatus`,
      `https://chromewebstore.googleapis.com/v2/publishers/${publisherId}/items/${extensionId}:fetchStatus`,
      `https://chromewebstore.googleapis.com/v2/publishers/${publisherId}/items/${extensionId}:publish`,
    ]);
  });

  it('stops when an upload fails and does not publish', async () => {
    const calls: string[] = [];
    const fetchImpl = async (url: string) => {
      calls.push(url);
      if (url === 'https://oauth2.googleapis.com/token') return jsonResponse({ access_token: 'token-1' });
      if (url.endsWith(':upload')) return jsonResponse({ uploadState: 'FAILED' });
      throw new Error(`unexpected request: ${url}`);
    };

    await expect(
      publishChromeUpdate({
        publisherId,
        extensionId,
        serviceAccount,
        zip: new Uint8Array([1]),
        fetch: fetchImpl,
      }),
    ).rejects.toThrow(/upload failed: FAILED/);
    expect(calls).toHaveLength(2);
  });

  it('fails when an upload stays in progress past the timeout', async () => {
    let clock = 0;
    const calls: string[] = [];
    const fetchImpl = async (url: string) => {
      calls.push(url);
      if (url === 'https://oauth2.googleapis.com/token') return jsonResponse({ access_token: 'token-1' });
      if (url.endsWith(':upload')) return jsonResponse({ uploadState: 'IN_PROGRESS' });
      if (url.endsWith(':fetchStatus')) return jsonResponse({ lastAsyncUploadState: 'IN_PROGRESS' });
      throw new Error('publish should not be called');
    };

    await expect(
      publishChromeUpdate({
        publisherId,
        extensionId,
        serviceAccount,
        zip: new Uint8Array([1]),
        fetch: fetchImpl,
        sleep: async () => {
          clock += 10;
        },
        now: () => clock,
        timeoutMs: 15,
        intervalMs: 0,
      }),
    ).rejects.toThrow(/timed out/);
    expect(calls.some((url) => url.endsWith(':publish'))).toBe(false);
  });

  it('reports Google API error details', async () => {
    const fetchImpl = async (url: string) => {
      if (url === 'https://oauth2.googleapis.com/token') return jsonResponse({ access_token: 'token-1' });
      return jsonResponse({ error: { code: 400, message: 'Version must be higher than the published version.' } }, 400);
    };

    await expect(
      publishChromeUpdate({
        publisherId,
        extensionId,
        serviceAccount,
        zip: new Uint8Array([1]),
        fetch: fetchImpl,
      }),
    ).rejects.toThrow(/Version must be higher than the published version/);
  });

  it.each(['FAILED', 'NOT_FOUND'])('stops when fetchStatus reports %s', async (state) => {
    const calls: string[] = [];
    const fetchImpl = async (url: string) => {
      calls.push(url);
      if (url === 'https://oauth2.googleapis.com/token') return jsonResponse({ access_token: 'token-1' });
      if (url.endsWith(':upload')) return jsonResponse({ uploadState: 'IN_PROGRESS' });
      if (url.endsWith(':fetchStatus')) return jsonResponse({ lastAsyncUploadState: state });
      throw new Error(`unexpected request: ${url}`);
    };

    await expect(
      publishChromeUpdate({
        publisherId,
        extensionId,
        serviceAccount,
        zip: new Uint8Array([1]),
        fetch: fetchImpl,
      }),
    ).rejects.toThrow(new RegExp(`upload failed: ${state}`));
    expect(calls.some((url) => url.endsWith(':publish'))).toBe(false);
  });

  it('reports publish API failures', async () => {
    const fetchImpl = async (url: string) => {
      if (url === 'https://oauth2.googleapis.com/token') return jsonResponse({ access_token: 'token-1' });
      if (url.endsWith(':upload')) return jsonResponse({ uploadState: 'SUCCEEDED' });
      return jsonResponse({ error: { code: 409, message: 'A submission is already in review.' } }, 409);
    };

    await expect(
      publishChromeUpdate({
        publisherId,
        extensionId,
        serviceAccount,
        zip: new Uint8Array([1]),
        fetch: fetchImpl,
      }),
    ).rejects.toThrow(/Chrome Web Store publish failed: 409 A submission is already in review/);
  });

  it('reports token exchange failures', async () => {
    const fetchImpl = async () =>
      jsonResponse({ error: 'invalid_grant', error_description: 'Invalid JWT signature.' }, 400);

    await expect(
      publishChromeUpdate({
        publisherId,
        extensionId,
        serviceAccount,
        zip: new Uint8Array([1]),
        fetch: fetchImpl,
      }),
    ).rejects.toThrow(/Invalid JWT signature/);
  });

  it('rejects an invalid extension id before calling the API', async () => {
    const fetchImpl = async () => {
      throw new Error('network should not be called');
    };
    await expect(
      publishChromeUpdate({
        publisherId,
        extensionId: 'not-an-extension-id',
        serviceAccount,
        zip: new Uint8Array([1]),
        fetch: fetchImpl,
      }),
    ).rejects.toThrow(/CHROME_EXTENSION_ID/);
  });
});

describe('publish-chrome CLI', () => {
  it('skips when no Chrome Web Store credentials are configured', async () => {
    const { stdout } = await execFileAsync(process.execPath, [publishScript, 'release/tab-dormancy-v0.3.0.zip'], {
      env: {},
    });
    expect(stdout).toMatch(/skipping/i);
  });

  it('fails when only some credentials are configured', async () => {
    await expect(
      execFileAsync(process.execPath, [publishScript, 'release/tab-dormancy-v0.3.0.zip'], {
        env: { CHROME_PUBLISHER_ID: publisherId },
      }),
    ).rejects.toThrow(/CHROME_EXTENSION_ID/);
  });

  it('fails when the service account JSON is invalid', async () => {
    await expect(
      execFileAsync(process.execPath, [publishScript, 'release/tab-dormancy-v0.3.0.zip'], {
        env: {
          CHROME_PUBLISHER_ID: publisherId,
          CHROME_EXTENSION_ID: extensionId,
          CHROME_SERVICE_ACCOUNT_JSON: 'not-json',
        },
      }),
    ).rejects.toThrow(/CHROME_SERVICE_ACCOUNT_JSON/);
  });

  it('fails when the package file is missing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tab-dormancy-chrome-'));
    try {
      await writeFile(join(root, 'missing.txt'), '');
      await expect(
        execFileAsync(process.execPath, [publishScript, join(root, 'missing.zip')], {
          env: {
            CHROME_PUBLISHER_ID: publisherId,
            CHROME_EXTENSION_ID: extensionId,
            CHROME_SERVICE_ACCOUNT_JSON: JSON.stringify(serviceAccount),
          },
        }),
      ).rejects.toThrow(/missing\.zip/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
