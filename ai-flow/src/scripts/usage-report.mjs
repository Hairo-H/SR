// usage-report.mjs — total token usage across a session and the subagents it spawned.
// Usage: node src/scripts/usage-report.mjs [--cwd <dir>] [--since <iso|epoch-ms>] [--session <id>]...
//        [--sessions <dir>] [--json | --md] [--root <dir>] [--help]
// Exit: 0 when the report was produced (even with zero matching sessions); 1 on a bad argument.
//
// Source: DSH keeps one projection cache per session at <DSH_HOME>/storages/session_projcache/sessions/<id>.json,
// carrying tokenUsage.totals (uncachedInputTokens / outputTokens / cacheReadTokens / cacheWriteTokens). Subagents are
// separate sessions with the same cwd, so summing by cwd + creation window totals parent and children. This is a
// harness-specific convenience: when the cache is absent or a newer format, say "unavailable" — never estimate.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCli, argValue, hasArg } from './_common.mjs';
import { locateLedger, readRecords, isHumanMessage, textOfContent } from './_ledger.mjs';

const FIELDS = ['uncachedInputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'];

function normalizeDir(dir) {
  const resolved = path.resolve(dir);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function parseSince(raw) {
  if (raw === null) return null;
  if (/^\d+$/.test(raw)) return Number(raw);
  const t = Date.parse(raw);
  return Number.isNaN(t) ? NaN : t;
}

function allValues(argv, name) {
  const out = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === name && i + 1 < argv.length) out.push(argv[i + 1]);
  return out;
}

function fmt(n) {
  return (n || 0).toLocaleString('en-US');
}

function shortId(id) {
  return id.replace(/^session-/, '').slice(0, 8);
}

function readSessions(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(dir, name);
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      continue;
    }
    const record = doc && doc.record;
    const identity = record && record.identity;
    const totals = record && record.rows && record.rows.tokenUsage && record.rows.tokenUsage.val
      && record.rows.tokenUsage.val.totals;
    if (!identity || !totals) continue;
    const stats = record.rows.sessionStats && record.rows.sessionStats.val;
    out.push({
      id: name.replace(/\.json$/, ''),
      cwd: identity.cwd || '',
      createdAt: identity.createdAt || 0,
      steps: (stats && stats.steps) || 0,
      ...Object.fromEntries(FIELDS.map((f) => [f, Number(f === 'uncachedInputTokens' ? totals.uncachedInputTokens ?? totals.inputTokens : totals[f]) || 0])),
    });
  }
  return out;
}

function parseArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return {};
  try {
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
}

/**
 * Per-session attribution: provider-reported usage from the ledger (not the projcache snapshot),
 * tool-result volume by tool, the largest single results, and repeated reads. Read-only.
 */
function printDetail(rows) {
  for (const r of rows) {
    const located = locateLedger(r.id, r.cwd);
    const records = readRecords(located.file);
    const locatedTag = located.via === 'none' ? 'unavailable' : 'ledger';
    const human = records.map((record) => isHumanMessage(record));
    const turnOf = (index) => {
      let turns = 0;
      for (let k = 0; k < index; k += 1) if (human[k]) turns += 1;
      return turns;
    };
    const usage = Object.fromEntries(FIELDS.map((f) => [f, 0]));
    const names = new Map();
    const byTool = new Map();
    const reads = new Map();
    const biggest = [];
    let steps = 0;
    let compactions = 0;
    for (let i = 0; i < records.length; i += 1) {
      const rec = records[i];
      const type = String(rec.type || '');
      if (type.startsWith('compaction/')) {
        compactions += 1;
        continue;
      }
      if (type === 'assistant/message') {
        const u = rec.data && rec.data.usage;
        if (u) {
          steps += 1;
          for (const field of FIELDS) usage[field] += Number(field === 'uncachedInputTokens' ? u.uncachedInputTokens ?? u.inputTokens : u[field]) || 0;
        }
        continue;
      }
      if (type === 'tool/call') {
        const name = String((rec.data && rec.data.name) || '?');
        const id = (rec.data && (rec.data.callId || (rec.data.message && rec.data.message.toolCallId))) || '';
        if (id) names.set(id, name);
        const entry = byTool.get(name) || { calls: 0, chars: 0, max: 0 };
        entry.calls += 1;
        byTool.set(name, entry);
        if (/^(read|Read)$/.test(name)) {
          const args = parseArgs(rec.data && rec.data.arguments);
          const file = String(args.file_path || args.path || '');
          if (file) {
            const key = file.split(/[\\/]/).pop();
            reads.set(key, (reads.get(key) || 0) + 1);
          }
        }
        continue;
      }
      if (type === 'tool/result') {
        const message = (rec.data && rec.data.message) || {};
        const id = message.toolCallId || (message.source && message.source.callId) || '';
        const name = names.get(id) || '(unmatched)';
        const chars = textOfContent(message.content).length;
        const entry = byTool.get(name) || { calls: 0, chars: 0, max: 0 };
        entry.chars += chars;
        if (chars > entry.max) entry.max = chars;
        byTool.set(name, entry);
        biggest.push({ chars, name, turn: turnOf(i) });
      }
    }
    biggest.sort((a, b) => b.chars - a.chars);
    const total = FIELDS.reduce((acc, f) => acc + usage[f], 0);
    console.log('');
    console.log(`session ${shortId(r.id)}  ${r.cwd}`);
    console.log(`  ledger       ${locatedTag}`);
    console.log(`  steps        ${r.steps} (projcache) / ${steps} (ledger usage records)`);
    console.log(`  provider     input ${fmt(usage.uncachedInputTokens)}  output ${fmt(usage.outputTokens)}`
      + `  cache-read ${fmt(usage.cacheReadTokens)}  cache-write ${fmt(usage.cacheWriteTokens)}  total ${fmt(total)}`);
    if (steps > 0) console.log(`  per step     cache-read ${fmt(Math.round(usage.cacheReadTokens / steps))}  (cost ~ steps x context)`);
    console.log(`  compactions  ${compactions} (ledger records)`);
    const tools = [...byTool.entries()].sort((a, b) => b[1].chars - a[1].chars);
    if (tools.length) {
      console.log('  tool output (result text chars)');
      for (const [name, entry] of tools.slice(0, 8)) {
        console.log(`    ${name.padEnd(12)} ${String(entry.calls).padStart(5)} calls  ${fmt(entry.chars).padStart(12)} chars  max ${fmt(entry.max)}`);
      }
    }
    if (biggest.length) {
      console.log('  largest results');
      for (const b of biggest.slice(0, 5)) console.log(`    ${fmt(b.chars).padStart(7)}  ${b.name}  turn ${b.turn}`);
    }
    const repeats = [...reads.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, 6);
    if (repeats.length) console.log(`  repeated reads  ${repeats.map(([name, n]) => `${name} x${n}`).join(', ')}`);
  }
}

export function run(argv, { root }) {
  const sessionsDir = argValue(argv, '--sessions')
    || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'storages', 'session_projcache', 'sessions');
  const cwdArg = argValue(argv, '--cwd') || root;
  const cwd = normalizeDir(cwdArg);
  const since = parseSince(argValue(argv, '--since'));
  if (Number.isNaN(since)) {
    console.error(`usage-report: --since "${argValue(argv, '--since')}" is not an ISO date or epoch-ms value`);
    return 1;
  }
  const wanted = new Set(allValues(argv, '--session'));
  const json = hasArg(argv, '--json');
  const md = hasArg(argv, '--md');

  const all = readSessions(sessionsDir);
  const rows = all
    .filter((s) => (wanted.size ? wanted.has(s.id) : true))
    .filter((s) => (wanted.size ? true : normalizeDir(s.cwd) === cwd))
    .filter((s) => (since === null || wanted.size ? true : s.createdAt >= since))
    .sort((a, b) => a.createdAt - b.createdAt);

  if (hasArg(argv, '--detail')) {
    if (rows.length === 0) console.log(`usage-report: no sessions found (cwd=${path.resolve(cwdArg)})`);
    printDetail(rows);
    return 0;
  }

  const sum = Object.fromEntries(FIELDS.map((f) => [f, rows.reduce((acc, r) => acc + r[f], 0)]));
  const steps = rows.reduce((acc, r) => acc + r.steps, 0);

  if (json) {
    console.log(JSON.stringify({
      source: sessionsDir,
      cwd: path.resolve(cwdArg),
      since: since === null ? null : new Date(since).toISOString(),
      sessions: rows.map((r) => ({ ...r, createdAt: new Date(r.createdAt).toISOString() })),
      total: { ...sum, steps },
    }, null, 2));
    return 0;
  }

  const scope = `cwd=${path.resolve(cwdArg)}${since === null ? '' : ` since=${new Date(since).toISOString()}`}${wanted.size ? ` session=${[...wanted].join(',')}` : ''}`;
  if (rows.length === 0) {
    console.log(`usage-report: no sessions found (${scope})`);
    console.log(`  looked in ${sessionsDir}`);
    console.log('  If the cache is missing, report "usage: unavailable" — do not estimate.');
    return 0;
  }

  if (md) {
    console.log('| Session | Steps | Input (uncached) | Cache read | Cache write | Output | Total |');
    console.log('|---|---:|---:|---:|---:|---:|---:|');
    for (const r of rows) {
      const total = r.uncachedInputTokens + r.outputTokens + r.cacheReadTokens + r.cacheWriteTokens;
      console.log(`| ${shortId(r.id)} | ${r.steps} | ${fmt(r.uncachedInputTokens)} | ${fmt(r.cacheReadTokens)} | ${fmt(r.cacheWriteTokens)} | ${fmt(r.outputTokens)} | ${fmt(total)} |`);
    }
    const total = FIELDS.reduce((acc, f) => acc + sum[f], 0);
    console.log(`| **TOTAL** (${rows.length} sessions) | ${steps} | ${fmt(sum.uncachedInputTokens)} | ${fmt(sum.cacheReadTokens)} | ${fmt(sum.cacheWriteTokens)} | ${fmt(sum.outputTokens)} | ${fmt(total)} |`);
    return 0;
  }

  console.log(`usage-report: ${scope}`);
  console.log(`  source: ${sessionsDir}`);
  console.log('');
  console.log('  session    steps   input(uncached)   cache-read   cache-write      output       total');
  for (const r of rows) {
    const total = r.uncachedInputTokens + r.outputTokens + r.cacheReadTokens + r.cacheWriteTokens;
    console.log(
      `  ${shortId(r.id)}  ${String(r.steps).padStart(5)}  ${fmt(r.uncachedInputTokens).padStart(15)}`
      + `  ${fmt(r.cacheReadTokens).padStart(11)}  ${fmt(r.cacheWriteTokens).padStart(11)}`
      + `  ${fmt(r.outputTokens).padStart(10)}  ${fmt(total).padStart(10)}`,
    );
  }
  const total = FIELDS.reduce((acc, f) => acc + sum[f], 0);
  console.log('');
  console.log(`  TOTAL       ${String(steps).padStart(5)}  ${fmt(sum.uncachedInputTokens).padStart(15)}`
    + `  ${fmt(sum.cacheReadTokens).padStart(11)}  ${fmt(sum.cacheWriteTokens).padStart(11)}`
    + `  ${fmt(sum.outputTokens).padStart(10)}  ${fmt(total).padStart(10)}`);
  console.log('');
  console.log('  note: cache-read tokens are cheap reuse, not new input; report them separately.');
  console.log('  note: a running session reports partial totals until its next message.');
  return 0;
}
run.help = () =>
  'Usage: node src/scripts/usage-report.mjs [--cwd <dir>] [--since <iso|epoch-ms>] [--session <id>]...\n' +
  '       [--sessions <dir>] [--json | --md | --detail] [--root <dir>]\n\n' +
  'Total the token usage of every DSH session created for this project (parent + subagents) from the session\n' +
  'projection cache. --since narrows to one turn, --session pins exact ids, --md prints a ledger-ready table.\n' +
  'Prints "no sessions found" rather than estimating when the cache is absent.';
runCli(run, import.meta.url);

