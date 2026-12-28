import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { parseServiceAccount, publishChromeUpdate } from './chrome-webstore.mjs';

const zipPath = process.argv[2];
if (!zipPath) {
  console.error('usage: node scripts/publish-chrome.mjs <package.zip>');
  process.exit(1);
}

const publisherId = (process.env.CHROME_PUBLISHER_ID ?? '').trim();
const extensionId = (process.env.CHROME_EXTENSION_ID ?? '').trim();
const serviceAccountRaw = (process.env.CHROME_SERVICE_ACCOUNT_JSON ?? '').trim();
const configured = [publisherId, extensionId, serviceAccountRaw].filter(Boolean);
if (configured.length === 0) {
  console.log('Chrome Web Store credentials are not set; skipping store publish.');
  process.exit(0);
}
const missing = [
  ['CHROME_PUBLISHER_ID', publisherId],
  ['CHROME_EXTENSION_ID', extensionId],
  ['CHROME_SERVICE_ACCOUNT_JSON', serviceAccountRaw],
]
  .filter(([, value]) => !value)
  .map(([name]) => name);
if (missing.length > 0) {
  console.error(
    `Set all of CHROME_PUBLISHER_ID, CHROME_EXTENSION_ID, and CHROME_SERVICE_ACCOUNT_JSON, or none of them. Missing: ${missing.join(', ')}`,
  );
  process.exit(1);
}

const version = basename(zipPath).match(/^tab-dormancy-v(.+)\.zip$/)?.[1] ?? basename(zipPath);
const serviceAccount = parseServiceAccount(serviceAccountRaw);
const zip = new Uint8Array(await readFile(zipPath));
const result = await publishChromeUpdate({ publisherId, extensionId, serviceAccount, zip });
const warnings = result.warningInfo?.warnings ?? [];
for (const warning of warnings) {
  console.warn(`Chrome Web Store warning: ${warning.reason ?? 'warning'} ${warning.description ?? ''}`.trim());
}
console.log(
  `Submitted Tab Dormancy ${version} to the Chrome Web Store (${result.state ?? 'submitted'}). Chrome will review it; this does not mean the version is public yet.`,
);
