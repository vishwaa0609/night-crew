import { DatabaseSync } from "node:sqlite";

export class CheckpointStore {
  private db: DatabaseSync;

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS checkpoints (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        thread_id TEXT NOT NULL,
        checkpoint_id TEXT NOT NULL UNIQUE,
        body TEXT NOT NULL
      )
    `);
  }

  put(threadId: string, checkpoint: any): void {
    const checkpointId = checkpoint.id || checkpoint.checkpoint_id || JSON.stringify(checkpoint);
    const body = typeof checkpoint === "string" ? checkpoint : JSON.stringify(checkpoint);
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO checkpoints (thread_id, checkpoint_id, body)
      VALUES (?, ?, ?)
    `);
    stmt.run(threadId, checkpointId, body);
  }

  latest(threadId: string): any {
    const stmt = this.db.prepare(`
      SELECT body FROM checkpoints
      WHERE thread_id = ?
      ORDER BY seq DESC
      LIMIT 1
    `);
    const row = stmt.get(threadId) as { body: string } | undefined;
    if (!row) return undefined;
    try {
      return JSON.parse(row.body);
    } catch {
      return row.body;
    }
  }

  threads(): string[] {
    const stmt = this.db.prepare(`
      SELECT DISTINCT thread_id FROM checkpoints
    `);
    const rows = stmt.all() as { thread_id: string }[];
    return rows.map((r) => r.thread_id);
  }

  delete(threadId: string): void {
    const stmt = this.db.prepare(`
      DELETE FROM checkpoints WHERE thread_id = ?
    `);
    stmt.run(threadId);
  }

  close(): void {
    this.db.close();
  }
}

export function saveCheckpoints(store: CheckpointStore, threadId: string) {
  return (event: any) => {
    if (event && event.kind === "workflow.checkpointed" && event.checkpoint) {
      store.put(threadId, event.checkpoint);
    }
  };
}
