export type InstallType = 'development' | 'normal' | 'sideload' | 'admin' | 'other' | 'unknown';

export type InstallInfo = {
  installType: InstallType;
  unpacked: boolean;
};

type SelfGetter = () => Promise<{ installType?: string }>;

const KNOWN_TYPES = new Set<InstallType>(['development', 'normal', 'sideload', 'admin', 'other']);

export function installInfoFromType(value: unknown): InstallInfo {
  const installType =
    typeof value === 'string' && KNOWN_TYPES.has(value as InstallType) ? (value as InstallType) : 'unknown';
  return { installType, unpacked: installType === 'development' };
}

function defaultSelfGetter(): SelfGetter | null {
  if (typeof chrome === 'undefined') return null;
  const management = chrome.management;
  if (!management?.getSelf) return null;
  return () => management.getSelf();
}

export async function readInstallInfo(getSelf?: SelfGetter): Promise<InstallInfo> {
  try {
    const getter = getSelf ?? defaultSelfGetter();
    if (!getter) return installInfoFromType(null);
    const self = await getter();
    return installInfoFromType(self.installType);
  } catch {
    return installInfoFromType(null);
  }
}

let cached: Promise<InstallInfo> | null = null;

export function getInstallInfo(): Promise<InstallInfo> {
  if (!cached) cached = readInstallInfo();
  return cached;
}
