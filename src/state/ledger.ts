import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export type BatchStatus = 'queued' | 'fixing' | 'verifying' | 'pr_opened' | 'rejected' | 'failed';

export interface LedgerEntry {
  key: string;
  rule: string;
  file: string;
  issueKeys: string[];
  issues?: any[];
  status: BatchStatus;
  prNumber?: number;
  prUrl?: string;
  reason?: string;
  /** The PR's SonarQube quality gate once known: OK or ERROR. */
  gate?: string;
  attempts: number;
  updatedAt: string;
}

export function batchKey(rule: string, file: string, issueKeys: string[]): string {
  const sorted = [...issueKeys].sort((a, b) => a.localeCompare(b));
  const hash = crypto.createHash('sha256').update(sorted.join(',')).digest('hex');
  const hex12 = hash.slice(0, 12);
  return `${rule}:${file}:${hex12}`;
}

export class Ledger {
  private filePath: string;
  private now: () => Date;
  private entries: Map<string, LedgerEntry> = new Map();
  private loaded: boolean = false;

  constructor(filePath: string, now: () => Date = () => new Date()) {
    this.filePath = filePath;
    this.now = now;
  }

  load(): void {
    if (!fs.existsSync(this.filePath)) {
      this.entries.clear();
      this.loaded = true;
      return;
    }
    try {
      const content = fs.readFileSync(this.filePath, 'utf-8');
      const data = JSON.parse(content);
      this.entries.clear();
      if (Array.isArray(data)) {
        for (const entry of data) {
          if (entry && entry.key) {
            this.entries.set(entry.key, entry);
          }
        }
      }
      this.loaded = true;
    } catch {
      this.entries.clear();
      this.loaded = true;
    }
  }

  save(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const listData = Array.from(this.entries.values());
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(listData, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.filePath);
  }

  has(key: string): boolean {
    if (!this.loaded) this.load();
    return this.entries.has(key);
  }

  get(key: string): LedgerEntry | undefined {
    if (!this.loaded) this.load();
    return this.entries.get(key);
  }

  upsert(partial: Partial<LedgerEntry> & { key: string }): LedgerEntry {
    if (!this.loaded) this.load();
    const existing = this.entries.get(partial.key);
    const nowIso = this.now().toISOString();

    let attempts = existing ? existing.attempts : 0;
    const newStatus = partial.status;

    if (newStatus === 'fixing' && (!existing || existing.status !== 'fixing')) {
      attempts += 1;
    } else if (partial.attempts !== undefined) {
      attempts = partial.attempts;
    }

    const merged: LedgerEntry = {
      key: partial.key,
      rule: partial.rule !== undefined ? partial.rule : existing ? existing.rule : '',
      file: partial.file !== undefined ? partial.file : existing ? existing.file : '',
      issueKeys: partial.issueKeys !== undefined ? partial.issueKeys : existing ? existing.issueKeys : [],
      status: newStatus !== undefined ? newStatus : existing ? existing.status : 'queued',
      prNumber: partial.prNumber !== undefined ? partial.prNumber : existing?.prNumber,
      prUrl: partial.prUrl !== undefined ? partial.prUrl : existing?.prUrl,
      reason: partial.reason !== undefined ? partial.reason : existing?.reason,
      gate: partial.gate !== undefined ? partial.gate : existing?.gate,
      attempts,
      updatedAt: nowIso,
    };

    this.entries.set(partial.key, merged);
    this.save();
    return merged;
  }

  list(): LedgerEntry[] {
    if (!this.loaded) this.load();
    return Array.from(this.entries.values());
  }

  stats(): Record<BatchStatus, number> {
    if (!this.loaded) this.load();
    const stats: Record<BatchStatus, number> = {
      queued: 0,
      fixing: 0,
      verifying: 0,
      pr_opened: 0,
      rejected: 0,
      failed: 0,
    };

    for (const entry of this.entries.values()) {
      if (stats[entry.status] !== undefined) {
        stats[entry.status]++;
      }
    }

    return stats;
  }
}
