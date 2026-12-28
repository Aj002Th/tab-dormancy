import { createSign } from 'node:crypto';

const API_ROOT = 'https://chromewebstore.googleapis.com';
const TOKEN_URI = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/chromewebstore';
const EXTENSION_ID = /^[a-p]{32}$/;

function base64url(input) {
  return Buffer.from(input).toString('base64url');
}

export function parseServiceAccount(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new Error('CHROME_SERVICE_ACCOUNT_JSON is empty');
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('CHROME_SERVICE_ACCOUNT_JSON must be valid JSON');
  }
  if (
    parsed === null ||
    typeof parsed !== 'object' ||
    parsed.type !== 'service_account' ||
    typeof parsed.client_email !== 'string' ||
    parsed.client_email.trim() === '' ||
    typeof parsed.private_key !== 'string' ||
    parsed.private_key.trim() === ''
  ) {
    throw new Error('CHROME_SERVICE_ACCOUNT_JSON must be a Google service account key');
  }
  return parsed;
}

export function createServiceAccountJwt(serviceAccount, { now = Date.now } = {}) {
  if (typeof serviceAccount?.client_email !== 'string' || typeof serviceAccount?.private_key !== 'string') {
    throw new Error('A service account with client_email and private_key is required');
  }
  const issuedAt = Math.floor(now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64url(
    JSON.stringify({
      iss: serviceAccount.client_email,
      scope: SCOPE,
      aud: TOKEN_URI,
      iat: issuedAt,
      exp: issuedAt + 3600,
    }),
  );
  const unsigned = `${header}.${payload}`;
  const signer = createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign(serviceAccount.private_key).toString('base64url');
  return `${unsigned}.${signature}`;
}

async function responseDetail(response) {
  const text = (await response.text()).trim();
  if (!text) return String(response.status);
  let detail = text;
  try {
    const body = JSON.parse(text);
    const message =
      body?.error?.message ??
      body?.error_description ??
      (typeof body?.error === 'string' ? body.error : undefined) ??
      body?.message;
    if (typeof message === 'string' && message.trim() !== '') detail = message;
  } catch {
    // Keep the raw response text when it is not JSON.
  }
  return `${response.status} ${detail.slice(0, 500)}`;
}

export async function getAccessToken({ serviceAccount, fetch: fetchImpl = globalThis.fetch, now = Date.now }) {
  const assertion = createServiceAccountJwt(serviceAccount, { now });
  const response = await fetchImpl(TOKEN_URI, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
  });
  if (!response.ok) {
    throw new Error(`Google access token request failed: ${await responseDetail(response)}`);
  }
  const body = await response.json();
  if (typeof body?.access_token !== 'string' || body.access_token === '') {
    throw new Error('Google access token response did not include an access token');
  }
  return body.access_token;
}

async function waitForUpload(fetchImpl, url, headers, options) {
  const deadline = options.now() + options.timeoutMs;
  while (true) {
    const response = await fetchImpl(url, { headers });
    if (!response.ok) {
      throw new Error(`Chrome Web Store upload status failed: ${await responseDetail(response)}`);
    }
    const body = await response.json();
    const state = body?.lastAsyncUploadState;
    if (state === 'SUCCEEDED') return body;
    if (state !== 'IN_PROGRESS') {
      throw new Error(`Chrome Web Store package upload failed: ${state ?? 'missing upload state'}`);
    }
    if (options.now() >= deadline) throw new Error('Chrome Web Store package upload timed out');
    await options.sleep(options.intervalMs);
  }
}

export async function publishChromeUpdate({
  publisherId,
  extensionId,
  serviceAccount,
  zip,
  fetch: fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
  timeoutMs = 10 * 60 * 1000,
  intervalMs = 10_000,
}) {
  if (!publisherId) throw new Error('CHROME_PUBLISHER_ID is required');
  if (!EXTENSION_ID.test(extensionId ?? '')) {
    throw new Error('CHROME_EXTENSION_ID must be a 32-character Chrome extension id');
  }
  if (!(zip instanceof Uint8Array) || zip.length === 0) {
    throw new Error('A non-empty extension package is required');
  }

  const token = await getAccessToken({ serviceAccount, fetch: fetchImpl, now });
  const headers = { Authorization: `Bearer ${token}` };
  const itemPath = `${API_ROOT}/v2/publishers/${encodeURIComponent(publisherId)}/items/${extensionId}`;

  const uploadResponse = await fetchImpl(
    `${API_ROOT}/upload/v2/publishers/${encodeURIComponent(publisherId)}/items/${extensionId}:upload`,
    {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/zip' },
      body: zip,
    },
  );
  if (!uploadResponse.ok) {
    throw new Error(`Chrome Web Store package upload failed: ${await responseDetail(uploadResponse)}`);
  }
  const upload = await uploadResponse.json();
  const uploadState = upload?.uploadState;
  if (uploadState === 'FAILED' || uploadState === 'NOT_FOUND') {
    throw new Error(`Chrome Web Store package upload failed: ${uploadState}`);
  }
  if (uploadState === 'IN_PROGRESS') {
    await waitForUpload(fetchImpl, `${itemPath}:fetchStatus`, headers, { sleep, now, timeoutMs, intervalMs });
  } else if (uploadState !== 'SUCCEEDED') {
    throw new Error(`Chrome Web Store package upload failed: ${uploadState ?? 'missing upload state'}`);
  }

  const publishResponse = await fetchImpl(`${itemPath}:publish`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  if (!publishResponse.ok) {
    throw new Error(`Chrome Web Store publish failed: ${await responseDetail(publishResponse)}`);
  }
  return publishResponse.json();
}
