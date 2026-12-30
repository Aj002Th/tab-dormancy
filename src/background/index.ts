import { ChromeBrowser } from '../platform/chrome-browser';
import { Repo } from '../platform/storage';
import { applyUnpackedMarkerSafely } from './build-marker';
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
  void applyUnpackedMarkerSafely(
    {
      setBadgeText: (details) => chrome.action.setBadgeText(details),
      setBadgeBackgroundColor: (details) => chrome.action.setBadgeBackgroundColor(details),
      setBadgeTextColor: (details) => chrome.action.setBadgeTextColor(details),
      setTitle: (details) => chrome.action.setTitle(details),
      setIcon: (details) => chrome.action.setIcon(details),
    },
    chrome.runtime.getManifest().version,
  );
}

markUnpacked();
chrome.runtime.onInstalled.addListener(markUnpacked);
chrome.runtime.onStartup.addListener(markUnpacked);
