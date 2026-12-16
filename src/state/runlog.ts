import fs from 'node:fs';
import path from 'node:path';

export interface RunLogEntry {
  ts: string;
  agent: string;
  event: string;
  detail: string;
}

export class RunLog {
  private filePath: string;
  private now: () => Date;

  constructor(filePath: string, now: () => Date = () => new Date()) {
    this.filePath = filePath;
    this.now = now;
  }

  append(agent: string, event: string, detail: string): RunLogEntry {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });

    const entry: RunLogEntry = {
      ts: this.now().toISOString(),
      agent,
      event,
      detail,
    };

    const line = JSON.stringify(entry) + '\n';
    fs.appendFileSync(this.filePath, line, 'utf-8');
    return entry;
  }

  read(): RunLogEntry[] {
    if (!fs.existsSync(this.filePath)) {
      return [];
    }
    try {
      const content = fs.readFileSync(this.filePath, 'utf-8');
      const lines = content.split('\n');
      const entries: RunLogEntry[] = [];
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed);
          if (parsed && typeof parsed === 'object') {
            entries.push(parsed as RunLogEntry);
          }
        } catch {
          // ignore invalid json lines
        }
      }
      return entries;
    } catch {
      return [];
    }
  }
}

export function formatTimeline(entries: RunLogEntry[]): string[] {
  if (entries.length === 0) {
    return [];
  }

  // Parse each entry to extract UTC time (HH:MM:SS), agent, event, detail
  const parsedItems = entries.map((e) => {
    let timeStr = '00:00:00';
    try {
      const d = new Date(e.ts);
      if (!Number.isNaN(d.getTime())) {
        const hh = String(d.getUTCHours()).padStart(2, '0');
        const mm = String(d.getUTCMinutes()).padStart(2, '0');
        const ss = String(d.getUTCSeconds()).padStart(2, '0');
        timeStr = `${hh}:${mm}:${ss}`;
      } else if (typeof e.ts === 'string' && e.ts.length >= 8) {
        // Fallback if ts is already a time string or ISO
        timeStr = e.ts.includes('T') ? e.ts.split('T')[1].slice(0, 8) : e.ts.slice(0, 8);
      }
    } catch {
      timeStr = String(e.ts);
    }

    return {
      time: timeStr,
      agent: String(e.agent || ''),
      event: String(e.event || ''),
      detail: String(e.detail || ''),
    };
  });

  // Find max widths for agent and event
  let maxAgentLen = 0;
  let maxEventLen = 0;
  for (const item of parsedItems) {
    if (item.agent.length > maxAgentLen) maxAgentLen = item.agent.length;
    if (item.event.length > maxEventLen) maxEventLen = item.event.length;
  }

  const lines: string[] = [];
  for (const item of parsedItems) {
    const paddedAgent = item.agent.padEnd(maxAgentLen, ' ');
    const paddedEvent = item.event.padEnd(maxEventLen, ' ');
    lines.push(`${item.time}  ${paddedAgent}  ${paddedEvent}  ${item.detail}`);
  }

  return lines;
}
