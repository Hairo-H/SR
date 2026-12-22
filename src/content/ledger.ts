import { LEDGER_STORAGE_KEY, type StoredJob } from '../shared/types';

export class DeliveryLedger {
  private entries: Record<string, StoredJob>;

  constructor(entries: Record<string, StoredJob> = {}) {
    this.entries = entries;
  }

  static async load(): Promise<DeliveryLedger> {
    try {
      const stored = await chrome.storage.local.get(LEDGER_STORAGE_KEY);
      const value = stored[LEDGER_STORAGE_KEY];
      return new DeliveryLedger(value && typeof value === 'object' ? (value as Record<string, StoredJob>) : {});
    } catch {
      return new DeliveryLedger();
    }
  }

  get(id: string): StoredJob | undefined {
    return this.entries[id];
  }

  async set(id: string, status: 'pending' | 'delivered', title: string): Promise<void> {
    this.entries[id] = { id, title, status, updatedAt: new Date().toISOString() };
    const all = Object.values(this.entries);
    if (all.length > 3000) {
      all.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
      for (const old of all.slice(0, all.length - 3000)) delete this.entries[old.id];
    }
    await chrome.storage.local.set({ [LEDGER_STORAGE_KEY]: this.entries });
  }

  async clear(): Promise<void> {
    this.entries = {};
    await chrome.storage.local.remove(LEDGER_STORAGE_KEY);
  }
}
