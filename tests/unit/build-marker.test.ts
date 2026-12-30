import { describe, expect, it, vi } from 'vitest';
import { applyUnpackedMarker, applyUnpackedMarkerSafely } from '../../src/background/build-marker';
import type { InstallInfo } from '../../src/platform/install-info';

function fakeAction() {
  return {
    setBadgeText: vi.fn(async () => {}),
    setBadgeBackgroundColor: vi.fn(async () => {}),
    setBadgeTextColor: vi.fn(async () => {}),
    setTitle: vi.fn(async () => {}),
    setIcon: vi.fn(async () => {}),
  };
}

const unpacked: InstallInfo = { installType: 'development', unpacked: true };

describe('applyUnpackedMarker', () => {
  it('sets the DEV badge and unpacked tooltip for development installs', async () => {
    const action = fakeAction();
    await applyUnpackedMarker(action, '0.2.10', async () => unpacked);
    expect(action.setBadgeText).toHaveBeenCalledWith({ text: 'DEV' });
    expect(action.setBadgeBackgroundColor).toHaveBeenCalledWith({ color: '#b45309' });
    expect(action.setBadgeTextColor).toHaveBeenCalledWith({ color: '#ffffff' });
    expect(action.setTitle).toHaveBeenCalledWith({
      title: 'Tab Dormancy (unpacked) v0.2.10',
    });
    expect(action.setIcon).toHaveBeenCalledWith({
      path: {
        16: 'icons/dev-16.png',
        32: 'icons/dev-32.png',
        48: 'icons/dev-48.png',
        128: 'icons/dev-128.png',
      },
    });
  });

  it('does nothing for non-development installs', async () => {
    for (const info of [
      { installType: 'normal', unpacked: false },
      { installType: 'sideload', unpacked: false },
      { installType: 'admin', unpacked: false },
      { installType: 'other', unpacked: false },
      { installType: 'unknown', unpacked: false },
    ] satisfies InstallInfo[]) {
      const action = fakeAction();
      await applyUnpackedMarker(action, '0.2.10', async () => info);
      expect(action.setBadgeText).not.toHaveBeenCalled();
      expect(action.setBadgeBackgroundColor).not.toHaveBeenCalled();
      expect(action.setBadgeTextColor).not.toHaveBeenCalled();
      expect(action.setTitle).not.toHaveBeenCalled();
      expect(action.setIcon).not.toHaveBeenCalled();
    }
  });

  it('is idempotent when applied again on worker restart', async () => {
    const action = fakeAction();
    await applyUnpackedMarker(action, '0.2.10', async () => unpacked);
    await applyUnpackedMarker(action, '0.2.10', async () => unpacked);
    expect(action.setBadgeText).toHaveBeenCalledTimes(2);
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ text: 'DEV' });
    expect(action.setTitle).toHaveBeenLastCalledWith({
      title: 'Tab Dormancy (unpacked) v0.2.10',
    });
  });

  it('swallows detection errors and reports them', async () => {
    const action = fakeAction();
    const onError = vi.fn();
    const error = new Error('detection failed');
    await expect(
      applyUnpackedMarkerSafely(
        action,
        '0.2.10',
        async () => {
          throw error;
        },
        onError,
      ),
    ).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledWith(error);
    expect(action.setBadgeText).not.toHaveBeenCalled();
  });

  it('swallows action errors and reports them', async () => {
    const action = fakeAction();
    const error = new Error('action failed');
    action.setBadgeText.mockRejectedValueOnce(error);
    const onError = vi.fn();
    await expect(applyUnpackedMarkerSafely(action, '0.2.10', async () => unpacked, onError)).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledWith(error);
  });
});
