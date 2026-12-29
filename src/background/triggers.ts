import { SYNC_KEY_PREFIX } from '../core/sync/model';
import type { Browser } from '../platform/browser';
import { ALARM_LOCKED, ALARM_SYNC } from '../shared/constants';
import type { TabDormancyService } from './service';

function safe(promise: Promise<unknown>): void {
  void promise.catch((error) => console.error('[tab-dormancy]', error));
}

export function registerTriggers(browser: Browser, service: TabDormancyService): void {
  browser.onInstalled(() => safe(service.bootstrap()));
  browser.onStartup(() => safe(service.bootstrap()));

  browser.onIdleStateChanged((state) => {
    if (state === 'idle') safe(service.runCleanup('idle'));
    else if (state === 'locked') safe(service.onLocked());
    else safe(service.onActive());
  });

  browser.onSyncChanged((changes) => {
    if (Object.keys(changes).some((key) => key.startsWith(SYNC_KEY_PREFIX))) {
      service.scheduleConfigSync(250);
    }
  });

  browser.onAlarm((alarm) => {
    if (alarm.name === ALARM_LOCKED) safe(service.onLockAlarm());
    if (alarm.name === ALARM_SYNC) safe(service.syncNow());
  });
}
