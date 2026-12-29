import { afterEach, describe, expect, it, vi } from 'vitest';
import { installInfoFromType, readInstallInfo } from '../../src/platform/install-info';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('install info', () => {
  it('marks development installs as unpacked', () => {
    expect(installInfoFromType('development')).toEqual({
      installType: 'development',
      unpacked: true,
    });
  });

  it('keeps store, sideload, policy and unknown installs not unpacked', () => {
    expect(installInfoFromType('normal')).toEqual({ installType: 'normal', unpacked: false });
    expect(installInfoFromType('sideload')).toEqual({ installType: 'sideload', unpacked: false });
    expect(installInfoFromType('admin')).toEqual({ installType: 'admin', unpacked: false });
    expect(installInfoFromType('other')).toEqual({ installType: 'other', unpacked: false });
    expect(installInfoFromType(undefined)).toEqual({ installType: 'unknown', unpacked: false });
    expect(installInfoFromType('mystery')).toEqual({ installType: 'unknown', unpacked: false });
  });

  it('reads installType through the injected getter', async () => {
    const getSelf = vi.fn(async () => ({ installType: 'development' }));
    await expect(readInstallInfo(getSelf)).resolves.toEqual({
      installType: 'development',
      unpacked: true,
    });
    expect(getSelf).toHaveBeenCalledTimes(1);
  });

  it('falls back to unknown when getSelf throws', async () => {
    await expect(
      readInstallInfo(async () => {
        throw new Error('management unavailable');
      }),
    ).resolves.toEqual({ installType: 'unknown', unpacked: false });
  });

  it('falls back to unknown when the management API is missing', async () => {
    vi.stubGlobal('chrome', {});
    await expect(readInstallInfo()).resolves.toEqual({
      installType: 'unknown',
      unpacked: false,
    });
  });

  it('falls back to unknown when chrome is undefined', async () => {
    vi.stubGlobal('chrome', undefined);
    await expect(readInstallInfo()).resolves.toEqual({
      installType: 'unknown',
      unpacked: false,
    });
  });

  it('falls back to unknown when getSelf returns a malformed result', async () => {
    await expect(readInstallInfo(async () => null as never)).resolves.toEqual({
      installType: 'unknown',
      unpacked: false,
    });
    await expect(readInstallInfo(async () => ({ installType: 42 as never }))).resolves.toEqual({
      installType: 'unknown',
      unpacked: false,
    });
  });

  it('caches the result of getInstallInfo', async () => {
    const getSelf = vi.fn(async () => ({ installType: 'development' }));
    vi.stubGlobal('chrome', { management: { getSelf } });
    vi.resetModules();
    const module = await import('../../src/platform/install-info');
    await expect(module.getInstallInfo()).resolves.toMatchObject({ unpacked: true });
    await expect(module.getInstallInfo()).resolves.toMatchObject({ unpacked: true });
    expect(getSelf).toHaveBeenCalledTimes(1);
  });
});
