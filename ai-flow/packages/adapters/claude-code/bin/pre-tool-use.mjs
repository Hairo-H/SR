#!/usr/bin/env node
import { evaluateClaudeCodeHook } from '../src/index.mjs';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
try {
  const { output } = await evaluateClaudeCodeHook(JSON.parse(raw.replace(/^\uFEFF/, '')));
  if (output) process.stdout.write(JSON.stringify(output) + '\n');
} catch (error) {
  process.stderr.write(`ADCP Claude Code hook error: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
