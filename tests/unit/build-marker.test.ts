import { describe, expect, it, vi } from 'vitest';
import { applyUnpackedMarker } from '../../src/background/build-marker';
import type { InstallInfo } from '../../src/platform/install-info';

function fakeAction() {
  return {
    setBadgeText: vi.fn(async () => {}),
    setBadgeBackgroundColor: vi.fn(async () => {}),
    setBadgeTextColor: vi.fn(async () => {}),
    setTitle: vi.fn(async () => {}),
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
});
