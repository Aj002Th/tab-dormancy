import { getInstallInfo, type InstallInfo } from '../platform/install-info';

export type MarkerAction = {
  setBadgeText(details: { text: string }): Promise<void>;
  setBadgeBackgroundColor(details: { color: string }): Promise<void>;
  setBadgeTextColor(details: { color: string }): Promise<void>;
  setTitle(details: { title: string }): Promise<void>;
  setIcon(details: { path: Record<string, string> }): Promise<void>;
};

export const UNPACKED_ICON_PATHS: Record<string, string> = {
  16: 'icons/dev-16.png',
  32: 'icons/dev-32.png',
  48: 'icons/dev-48.png',
  128: 'icons/dev-128.png',
};

export async function applyUnpackedMarker(
  action: MarkerAction,
  version: string,
  readInfo: () => Promise<InstallInfo> = getInstallInfo,
): Promise<void> {
  const info = await readInfo();
  if (!info.unpacked) return;
  await Promise.all([
    action.setBadgeText({ text: 'DEV' }),
    action.setBadgeBackgroundColor({ color: '#b45309' }),
    action.setBadgeTextColor({ color: '#ffffff' }),
    action.setTitle({ title: `Tab Dormancy (unpacked) v${version}` }),
    action.setIcon({ path: UNPACKED_ICON_PATHS }),
  ]);
}

export function applyUnpackedMarkerSafely(
  action: MarkerAction,
  version: string,
  readInfo: () => Promise<InstallInfo> = getInstallInfo,
  onError: (error: unknown) => void = (error) => console.error('[tab-dormancy]', error),
): Promise<void> {
  return applyUnpackedMarker(action, version, readInfo).catch((error: unknown) => {
    onError(error);
  });
}
