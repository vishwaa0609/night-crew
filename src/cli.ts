#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { createContext } from './context.js';
import { runNightShift, quotaStoppedToday } from './crew/night.js';
import { watchQualityGates } from './crew/gate-watch.js';
import { publishMorningReport } from './crew/morning.js';
import { createCrewAgents, runCrewAgent } from './crew/agents.js';
import { quotaDayTimeZone } from './crew/models.js';
import { Ledger } from './state/ledger.js';
import { RunLog, formatTimeline } from './state/runlog.js';
import path from 'node:path';
import fs from 'node:fs';

export function parseUntil(hhmm: string, now: Date = new Date()): Date {
  const parts = hhmm.split(':');
  const targetHour = Number.parseInt(parts[0], 10);
  const targetMinute = Number.parseInt(parts[1] || '0', 10);

  const target = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    targetHour,
    targetMinute,
    0,
    0
  ));

  if (target.getTime() <= now.getTime()) {
    target.setUTCDate(target.getUTCDate() + 1);
  }
  return target;
}

export function parseCliArgs(args: string[]) {
  const options = {
    until: { type: 'string' as const },
    'max-batches': { type: 'string' as const },
    'dry-run': { type: 'boolean' as const },
    'retry-all': { type: 'boolean' as const },
    only: { type: 'string' as const },
    'backup-slot': { type: 'boolean' as const },
  };
  const { values, positionals } = parseArgs({ args, options, allowPositionals: true });

  const command = positionals[0];
  return { command, ...values };
}

async function main() {
  const args = process.argv.slice(2);
  const parsed = parseCliArgs(args);
  
  if (!parsed.command) {
    console.error('Usage: night-crew <command> [options]');
    process.exit(1);
  }

  try {
    if (parsed.command === 'run') {
      let config;
      try {
        config = loadConfig();
      } catch (err: any) {
        console.error(`Error loading config: ${err.message}`);
        process.exit(1);
      }

      const ctx = await createContext(config);
      let untilDate: Date | undefined;
      if (parsed.until) {
        untilDate = parseUntil(parsed.until);
      }
      const maxBatches = parsed['max-batches'] ? Number.parseInt(parsed['max-batches'], 10) : undefined;
      const dryRun = parsed['dry-run'] || false;
      const retryAll = parsed['retry-all'] || false;

      const stats = await runNightShift(ctx, {
        until: untilDate,
        maxBatches,
        dryRun,
        retryAll,
        only: parsed.only || undefined,
        backupSlot: parsed['backup-slot'] || false,
      });
      console.log(JSON.stringify(stats, null, 2));
    } else if (parsed.command === 'gates') {
      let config;
      try {
        config = loadConfig();
      } catch (err: any) {
        console.error(`Error loading config: ${err.message}`);
        process.exit(1);
      }
      const ctx = await createContext(config);
      await watchQualityGates({
        ledger: ctx.ledger,
        sonar: ctx.sonar,
        runlog: ctx.runlog,
        projectKey: config.SONAR_PROJECT_KEY,
        commentOnPr: async (prNumber: number, comment: string) => {
          await ctx.github.commentOnIssue(prNumber, comment);
        },
        closePr: async (prNumber: number) => {
          await ctx.github.closePullRequest(prNumber);
        },
      });
    } else if (parsed.command === 'report') {
      const config = loadConfig();
      const ctx = await createContext(config);
      const quotaTz = quotaDayTimeZone(config.NIGHT_CREW_MODELS.split(',')[0]);
      const spent = quotaStoppedToday(config.STATE_DIR, new Date(), quotaTz);
      const agents = createCrewAgents(ctx.router.id);
      const result = await publishMorningReport({
        ledgerEntries: ctx.ledger.list(),
        runlogEntries: ctx.runlog.read(),
        now: new Date(),
        reporter: spent ? null : (factsJson) => runCrewAgent(ctx, agents.reporter, factsJson),
        writeFile: (relPath, content) => {
          for (const base of [process.cwd(), config.STATE_DIR]) {
            const p = path.join(base, relPath);
            fs.mkdirSync(path.dirname(p), { recursive: true });
            fs.writeFileSync(p, content, 'utf-8');
          }
        },
        createIssue: async (title, body, labels) => {
          try {
            return await ctx.github.createIssue({ title, body, labels });
          } catch {
            return await ctx.github.createIssue({ title, body, labels: [] });
          }
        },
        log: (event, detail) => ctx.runlog.append('reporter', event, detail),
      });
      console.log(`Morning report: ${result.path} (${result.byAgent ? 'Reporter agent' : 'facts only'})${result.issueUrl ? `, ${result.issueUrl}` : ''}`);
    } else if (parsed.command === 'log') {
      const stateDir = process.env.STATE_DIR || 'state';
      const runlog = new RunLog(path.join(stateDir, 'runlog.jsonl'));
      const entries = runlog.read();
      const lines = formatTimeline(entries);
      for (const line of lines) {
        console.log(line);
      }
    } else if (parsed.command === 'status') {
      const stateDir = process.env.STATE_DIR || 'state';
      const ledger = new Ledger(path.join(stateDir, 'ledger.json'));
      ledger.load();
      const st = ledger.stats();
      console.log(JSON.stringify(st, null, 2));
    } else {
      console.error(`Unknown command: ${parsed.command}`);
      process.exit(1);
    }
  } catch (err: any) {
    console.error(`Error executing command ${parsed.command}: ${err.message}`);
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
