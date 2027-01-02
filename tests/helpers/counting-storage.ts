import type { StorageArea } from '../../src/platform/storage';
import { MemoryStorage } from './memory-storage';

export class CountingStorage extends MemoryStorage implements StorageArea {
  getKeys: string[] = [];
  getCount = 0;
  setCount = 0;
  removeCount = 0;

  reset(): void {
    this.getKeys = [];
    this.getCount = 0;
    this.setCount = 0;
    this.removeCount = 0;
  }

  override async get(keys?: string | string[] | null): Promise<Record<string, unknown>> {
    this.getCount += 1;
    if (keys === null || keys === undefined) this.getKeys.push('*');
    else if (Array.isArray(keys)) this.getKeys.push(...keys);
    else this.getKeys.push(keys);
    return super.get(keys);
  }

  override async set(items: Record<string, unknown>): Promise<void> {
    this.setCount += 1;
    await super.set(items);
  }

  override async remove(keys: string | string[]): Promise<void> {
    this.removeCount += 1;
    await super.remove(keys);
  }
}
