// ai-check.mjs — optional hook entry: per-turn tool-call budget. NOT wired by default.
//
// The kit's default wiring is src/scripts/flow-guard.mjs. This script is the optional §11 budget
// counter; wire it yourself if you want a hard cap:
//   .claude/hooks.json → PreToolUse matcher "*" → node "${CLAUDE_PROJECT_DIR}/src/scripts/ai-check.mjs"
//
// Hook semantics differ by harness: exit 2 blocks in the protocol, but some shell layers coerce it
// to 1, which blocks nothing. A refusal is therefore emitted as the structured JSON the host
// actually honours, and the exit code stays 0. Manual modes still use exit codes:
//   node src/scripts/ai-check.mjs --check env    → run env-check
//   node src/scripts/ai-check.mjs --check turn   → run turn-close
import { runCli, argValue, readCounter, writeCounter } from './_common.mjs';
import { run as runEnvCheck } from './env-check.mjs';
import { run as runTurnClose } from './turn-close.mjs';

const WARN = 15;
const DENY = 24;

function readHookPayload() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve(null);
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { data += c; });
    process.stdin.on('end', () => {
      if (!data.trim()) return resolve(null);
      try { resolve(JSON.parse(data)); } catch { resolve(null); }
    });
    process.stdin.on('error', () => resolve(null));
  });
}

/** The refusal the host actually honours (same shape flow-guard.mjs emits). */
function deny(reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  }) + '\n');
}

export async function run(argv, { root }) {
  const check = argValue(argv, '--check');
  if (check === 'env') return runEnvCheck(argv, { root });
  if (check === 'turn') return runTurnClose(argv, { root });

  const payload = await readHookPayload();
  if (!payload) {
    console.log('ai-check: no hook payload on stdin; pass. (Use --check env|turn for manual checks.)');
    return 0;
  }

  const event = payload.hook_event_name;

  if (event === 'UserPromptSubmit') {
    try { writeCounter(root, { count: 0 }); } catch { /* fail-open: a broken counter must not block */ }
    console.log('ai-check: new turn — call counter reset.');
    return 0;
  }

  if (event === 'PreToolUse') {
    let counter = { count: 0 };
    try {
      counter = readCounter(root);
      counter.count = (counter.count || 0) + 1;
      writeCounter(root, counter);
    } catch {
      return 0; // cannot count → cannot judge → allow
    }
    if (counter.count >= DENY) {
      deny(
        `ai-check: 本轮已 ${counter.count} 次工具调用，超过预算上限 ${DENY}（宪法 §11）。\n` +
        '停下来收尾：跑 node src/scripts/turn-close.mjs，把剩余工作写成下一步，开新会话继续。',
      );
      return 0;
    }
    if (counter.count >= WARN) console.log(`ai-check: WARN — ${counter.count} tool calls this turn (limit ${DENY}).`);
    return 0;
  }

  return 0;
}
run.help = () =>
  'Usage: node src/scripts/ai-check.mjs [--check env|turn] [--root <dir>]\n\n' +
  'Optional hook entry: counts tool calls per turn and enforces the budget (warn 15 / deny 24).\n' +
  'Emits a structured permissionDecision=deny (exit 0) because some host shells coerce exit 2 to 1.\n' +
  'Not wired by default — the default hook is flow-guard.mjs.';
runCli(run, import.meta.url);
