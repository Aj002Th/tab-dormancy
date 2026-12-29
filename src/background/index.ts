import { ChromeBrowser } from '../platform/chrome-browser';
import { Repo } from '../platform/storage';
import { applyUnpackedMarker } from './build-marker';
import { createMessageHandler } from './messages';
import { TabDormancyService } from './service';
import { registerTriggers } from './triggers';

const browser = new ChromeBrowser();
const repo = new Repo(browser.storageLocal, browser.storageSession);
const service = new TabDormancyService({
  browser,
  repo,
  now: () => Date.now(),
  id: () => crypto.randomUUID(),
  userAgent: () => navigator.userAgent,
});

void service.bootstrap();
registerTriggers(browser, service);
chrome.runtime.onMessage.addListener(createMessageHandler(service));

function markUnpacked(): void {
  void applyUnpackedMarker(
    {
      setBadgeText: (details) => chrome.action.setBadgeText(details),
      setBadgeBackgroundColor: (details) => chrome.action.setBadgeBackgroundColor(details),
      setBadgeTextColor: (details) => chrome.action.setBadgeTextColor(details),
      setTitle: (details) => chrome.action.setTitle(details),
    },
    chrome.runtime.getManifest().version,
  ).catch((error) => console.error('[tab-dormancy]', error));
}

markUnpacked();
chrome.runtime.onInstalled.addListener(markUnpacked);
chrome.runtime.onStartup.addListener(markUnpacked);
