#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { createContext } from './context.js';
import { runNightShift } from './crew/night.js';
import { watchQualityGates } from './crew/gate-watch.js';
import { writeMorningReport, summarizeNight, fallbackReport } from './crew/report.js';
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
      let config;
      try {
        config = loadConfig();
      } catch (err: any) {
        // Report can work with state dir if config is missing or partial, but loadConfig requires vars. Let's try loadConfig or fallback state dir
        config = { STATE_DIR: process.env.STATE_DIR || 'state', SONAR_PROJECT_KEY: '', SONAR_ORG: '', TARGET_REPO: '', TARGET_DIR: '', GITHUB_TOKEN: '', OPENROUTER_API_KEY: '', GEMINI_API_KEY: '', SONAR_TOKEN: '' } as any;
      }
      const stateDir = config.STATE_DIR || 'state';
      const ledger = new Ledger(path.join(stateDir, 'ledger.json'));
      const runlog = new RunLog(path.join(stateDir, 'runlog.jsonl'));
      ledger.load();
      const entries = ledger.list();
      const runlogEntries = runlog.read();

      // issues before = first "issues_listed" count of the day from runlog
      let issuesBefore = 0;
      const issuesListedEvent = runlogEntries.find((e) => e.event === 'issues_listed');
      if (issuesListedEvent && issuesListedEvent.detail) {
        const m = issuesListedEvent.detail.match(/\d+/);
        if (m) issuesBefore = Number.parseInt(m[0], 10);
      }
      let issuesAfter = issuesBefore; // fallback

      const summary = summarizeNight(entries, runlogEntries, issuesBefore, issuesAfter);
      
      let configReal: any = {};
      try {
        configReal = loadConfig();
      } catch {
        // ignore
      }

      const reporterFn = async (sum: any) => fallbackReport(sum);
      const ctx = {
        reporter: reporterFn,
        writeFile: async (p: string, content: string) => {
          fs.mkdirSync(path.dirname(p), { recursive: true });
          fs.writeFileSync(p, content, 'utf-8');
        },
        createIssue: async (title: string, body: string, labels: string[]) => {
          // if github token available
          if (configReal.GITHUB_TOKEN) {
            // write issue via github client if needed
          }
        },
        runlog,
      };

      await writeMorningReport(ctx as any, summary);
      console.log('Morning report written successfully.');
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
