import { describe, expect, it } from 'vitest';
import { installTypeLabel } from '../../src/ui/dashboard/install-type-label';

describe('installTypeLabel', () => {
  it('labels every install type in Chinese', () => {
    expect(installTypeLabel('development', 'zh')).toBe('未打包（开发者加载）');
    expect(installTypeLabel('normal', 'zh')).toBe('商店安装');
    expect(installTypeLabel('sideload', 'zh')).toBe('旁加载');
    expect(installTypeLabel('admin', 'zh')).toBe('策略安装');
    expect(installTypeLabel('other', 'zh')).toBe('其他');
    expect(installTypeLabel('unknown', 'zh')).toBe('未知');
  });

  it('labels every install type in English', () => {
    expect(installTypeLabel('development', 'en')).toBe('Unpacked (developer)');
    expect(installTypeLabel('normal', 'en')).toBe('Store install');
    expect(installTypeLabel('sideload', 'en')).toBe('Sideloaded');
    expect(installTypeLabel('admin', 'en')).toBe('Managed by policy');
    expect(installTypeLabel('other', 'en')).toBe('Other');
    expect(installTypeLabel('unknown', 'en')).toBe('Unknown');
  });
});
