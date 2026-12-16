#!/usr/bin/env node
import { parseArgs } from 'node:util';

export function parseCliArgs(args: string[]) {
  const options = {
    until: { type: 'string' as const },
    'max-batches': { type: 'string' as const },
    'dry-run': { type: 'boolean' as const },
  };
  const { values, positionals } = parseArgs({ args, options, allowPositionals: true });

  const command = positionals[0];
  return { command, ...values };
}

function main() {
  const args = process.argv.slice(2);
  const parsed = parseCliArgs(args);
  
  if (!parsed.command) {
    console.error('Usage: night-crew <command> [options]');
    process.exit(1);
  }

  // Implementation logic will go here once dependencies are wired up.
  console.log(`Running command: ${parsed.command}`, parsed);
}

if (import.meta.url === new URL(import.meta.url, 'file://').href) {
  // ESM-compatible entry point check
  if (process.argv[1] === new URL(import.meta.url).pathname) {
    main();
  }
}
