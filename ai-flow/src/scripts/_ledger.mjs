// _ledger.mjs — read DSH session ledgers: the only durable, model-proof record of a turn.
//
// Why the ledger and nothing else: a policy file is written by the AI, so a policy file can be
// forged or forgotten. The harness writes `user/message`, `tool/call`, `tool/result` and
// `hook/invoked`/`hook/result` itself, in order. Everything the flow guard needs to know about
// "what did the human say this turn" and "what did the AI actually call" is in there.
//
// No third-party packages. Works without zstd (older Node): an unreadable ledger yields no
// records, and every caller treats "no records" as "no evidence" — never as a violation.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';

// zstd landed in node:zlib progressively; a static import would break older Node at load time.
const nodeZlib = (() => {
  try {
    return createRequire(import.meta.url)('node:zlib');
  } catch {
    return {};
  }
})();
const zstdDecompressSync = typeof nodeZlib.zstdDecompressSync === 'function' ? nodeZlib.zstdDecompressSync : null;

/** Session-directory slug for a cwd: separators become `-`, other non-ASCII characters `~XXXX`. */
export function slugOf(cwd) {
  let out = '';
  for (const ch of String(cwd ?? '')) {
    if (ch === ':') continue;
    if (ch === '\\' || ch === '/') out += '-';
    else if (/[A-Za-z0-9._-]/.test(ch)) out += ch;
    else out += `~${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
  }
  return `--${out}--`;
}

/** Candidate `.../sessions` roots, in priority order, deduplicated. */
export function sessionsBases(env = process.env) {
  const homes = [env.DSH_HOME, join(homedir(), '.dsh')];
  if (env.USERPROFILE) homes.push(join(env.USERPROFILE, '.dsh'));
  if (env.HOME) homes.push(join(env.HOME, '.dsh'));
  const bases = [];
  for (const home of homes) {
    if (!home) continue;
    const base = /[\\/]sessions$/.test(home) ? home : join(home, 'sessions');
    try {
      if (existsSync(base) && !bases.includes(base)) bases.push(base);
    } catch {
      /* unreadable home: skip */
    }
  }
  return bases;
}

function newestSessionFile(dir) {
  let names = [];
  try {
    names = readdirSync(dir).filter((name) => /^session.*\.jsonl(\.zstd)?$/.test(name));
  } catch {
    return null;
  }
  if (names.length === 0) return null;
  const scored = names.map((name) => {
    let mtime = 0;
    try {
      mtime = statSync(join(dir, name)).mtimeMs;
    } catch {
      /* stat race: treat as oldest */
    }
    return { name, priority: name.startsWith('session.v4') ? 1 : 0, mtime };
  });
  scored.sort((a, b) => b.priority - a.priority || b.mtime - a.mtime);
  return join(dir, scored[0].name);
}

/** The session id has appeared with and without a `session-` prefix; try every variant. */
function idVariants(sessionId) {
  const id = String(sessionId ?? '');
  if (id === '') return [];
  const bare = id.replace(/^session-/, '');
  return [...new Set([id, bare, `session-${bare}`])];
}

/**
 * Locate a session's ledger: by slug first, then by scanning the sessions root (the directory
 * naming rule has changed across harness versions).
 * @returns {{file: string|null, via: string}}
 */
export function locateLedger(sessionId, cwd, env = process.env) {
  const bases = sessionsBases(env);
  const slug = slugOf(cwd ?? '');
  // A payload that carries no session id (a gate probe, a subagent stop hook, a hand-rolled
  // invocation) used to produce no ids and therefore no ledger: every caller then saw "zero calls"
  // instead of "no evidence", and the first caller to *write* that zero published a lie. The
  // harness exports DSH_SESSION_ID to tool shells, so it is a safe second source; when both are
  // missing the answer stays honest — no ledger.
  const ids = idVariants(sessionId || env.DSH_SESSION_ID);
  for (const base of bases) {
    for (const id of ids) {
      const file = newestSessionFile(join(base, slug, id));
      if (file) return { file, via: `slug:${slug}` };
    }
  }
  for (const base of bases) {
    let names = [];
    try {
      names = readdirSync(base);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!ids.includes(name)) continue;
      const file = newestSessionFile(join(base, name));
      if (file) return { file, via: `scan:${name}` };
    }
  }
  return { file: null, via: 'none' };
}

/** A zstd file holds concatenated frames; find every frame magic and inflate them in order. */
function decompressMultiFrame(buffer) {
  const magic = [0x28, 0xb5, 0x2f, 0xfd];
  const offsets = [];
  for (let i = 0; i + 4 <= buffer.length; i += 1) {
    if (magic.every((byte, k) => buffer[i + k] === byte)) offsets.push(i);
  }
  const parts = [];
  for (let cursor = 0; cursor < offsets.length; cursor += 1) {
    let end = offsets[cursor + 1] ?? buffer.length;
    let attempt = cursor + 1;
    for (;;) {
      try {
        parts.push(zstdDecompressSync(buffer.subarray(offsets[cursor], end)));
        break;
      } catch {
        if (attempt >= offsets.length) break;
        end = offsets[attempt + 1] ?? buffer.length;
        attempt += 1;
      }
    }
  }
  return Buffer.concat(parts).toString('utf8');
}

/**
 * Read a ledger file into records. Any failure (missing, locked, no zstd support, truncated
 * window) returns what could be parsed so far — callers must treat the result as partial.
 */
export function readRecords(file) {
  const out = [];
  if (!file) return out;
  let text = '';
  try {
    const buffer = readFileSync(file);
    text = file.endsWith('.zstd') ? (zstdDecompressSync ? decompressMultiFrame(buffer) : '') : buffer.toString('utf8');
  } catch {
    return out;
  }
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    try {
      const record = JSON.parse(trimmed.replace(/^\uFEFF/, ''));
      if (record && typeof record.type === 'string') out.push(record);
    } catch {
      /* decompression windows can cut the first line of a frame; ignore the fragment */
    }
  }
  return out;
}

/** Flatten a content array to its text blocks. */
export function textOfContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => (block && block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .join('');
}

/**
 * True for a message the human typed. Context injected by the hook bridge is also a user
 * message (`source.kind === 'hooks-claude-code'`); counting that as a human instruction would
 * let the guard satisfy its own gates.
 */
const INJECTED_SOURCES = new Set([
  'hooks-claude-code', 'runtime-context', 'system-reminder',
  'agent-instructions', 'skill-catalog', 'time-context', 'compaction',
]);
const INJECTED_TEXT = /^(?:Current runtime context\.|This snapshot supersedes|Current working directory:)/;
/** DSH also writes reminders as their own user record; strip them before deciding. */
const REMINDER = /^\s*<system-reminder>[\s\S]*?<\/system-reminder>\s*/;

/**
 * Bodies DSH writes into the user role on the human behalf. They are framing, not instructions
 * the human typed, so no gate may read a phrase out of them: a subagent completion notice once
 * measured 2212 characters and hid the human own words (Block 51/52). Anchored at the start of
 * the body on purpose - a human may quote these markers mid-message.
 */
const INJECTED_BODIES = [
  /^\s*Current runtime context\./i,
  /^\s*This snapshot supersedes/i,
  /^\s*Current working directory:/i,
  /^\s*<system-reminder>/i,
  /^\s*<command-name>/i,
  /^\s*(?:Background )?subagent\b[^\n]{0,200}\b(?:finished|completed|failed)\b/i,
];

/** True when a user-role body is machine framing rather than something the human typed. */
export function isInjectedBody(text) {
  const value = typeof text === 'string' ? text.trim() : '';
  if (value.length === 0) return false;
  return INJECTED_BODIES.some((pattern) => pattern.test(value));
}

/** What the human actually typed: leading reminder blocks and framing removed, trimmed. */
export function humanBodyOf(record) {
  let text = textOfContent(record?.data?.content);
  for (let i = 0; i < 8; i += 1) {
    const next = text.replace(REMINDER, '');
    if (next === text) break;
    text = next;
  }
  return text.trim();
}

export function isHumanMessage(record) {
  if (!record || record.type !== 'user/message') return false;
  const kind = record.data?.source?.kind;
  if (typeof kind === 'string' && INJECTED_SOURCES.has(kind)) return false;
  const text = textOfContent(record.data?.content).trim();
  if (INJECTED_TEXT.test(text) || isInjectedBody(text)) return false;
  const body = humanBodyOf(record);
  return body.length > 0 && !isInjectedBody(body);
}

/** Index of the last human message, or -1 when the ledger holds none. */
export function lastHumanIndex(records) {
  for (let i = records.length - 1; i >= 0; i -= 1) if (isHumanMessage(records[i])) return i;
  return -1;
}

/** Text of the last human message (empty when there is none; never a machine body). */
export function lastHumanText(records) {
  const index = lastHumanIndex(records);
  if (index < 0) return '';
  const body = humanBodyOf(records[index]);
  return isInjectedBody(body) ? '' : body;
}

const COMMAND_KEYS = ['command', 'cmd', 'script', 'shell_command', 'shellCommand'];
const CALL_NAME_KEYS = ['name', 'tool', 'toolName', 'tool_name'];
const CALL_INPUT_KEYS = ['input', 'args', 'parameters', 'arguments', 'tool_input'];

/** Parse a string that looks like JSON; anything else is returned untouched. Never throws. */
function tolerantJson(value, depth = 0) {
  if (typeof value !== 'string' || depth > 3) return value;
  const text = value.trim();
  if (text === '' || !/^[[{]/.test(text)) return value;
  try {
    return JSON.parse(text);
  } catch {
    return value;
  }
}

/** Pull a command out of any argument shape; bounded recursion, never throws. */
function commandOf(value, depth = 0) {
  if (depth > 6 || value === null || value === undefined) return '';
  if (typeof value === 'string') {
    const parsed = tolerantJson(value, depth);
    return parsed === value ? value : commandOf(parsed, depth + 1);
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => commandOf(item, depth + 1))
      .filter((item) => item !== '')
      .join(' ');
  }
  if (typeof value !== 'object') return '';
  for (const key of COMMAND_KEYS) {
    if (typeof value[key] === 'string' && value[key].trim() !== '') return value[key];
  }
  for (const key of ['args', 'arguments', 'body', 'input', 'parameters', 'tool_input', 'function']) {
    if (value[key] === undefined || value[key] === null) continue;
    const found = commandOf(value[key], depth + 1);
    if (found !== '') return found;
  }
  return '';
}

/**
 * The shell command inside a tool-call payload, or `''`. JSON-string payloads
 * (`'{"command":"node x.mjs"}'`) are parsed first; a failed parse, or a payload with no
 * recognised key, falls back to the raw string. Plain object payloads behave as before.
 */
export function shellCommandOf(args) {
  if (!args) return '';
  const found = commandOf(args);
  if (found !== '') return found;
  return typeof args === 'string' ? args : '';
}

/** Stringify tool-call arguments so a matcher can search them without unpacking each tool. */
export function argsText(args) {
  if (typeof args === 'string') return args;
  try {
    return JSON.stringify(args ?? {});
  } catch {
    return '';
  }
}

/** One uniform `{name, args}` from any per-call payload shape. */
function normalizedCall(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const fn = raw.function && typeof raw.function === 'object' ? raw.function : null;
  let name = '';
  for (const key of CALL_NAME_KEYS) {
    if (typeof raw[key] === 'string' && raw[key] !== '') {
      name = raw[key];
      break;
    }
  }
  if (name === '' && fn && typeof fn.name === 'string') name = fn.name;
  let input;
  for (const key of CALL_INPUT_KEYS) {
    if (raw[key] !== undefined && raw[key] !== null) {
      input = raw[key];
      break;
    }
  }
  if (input === undefined && fn) input = fn.arguments;
  return { name, args: tolerantJson(input ?? {}) };
}

function isEmptyArgs(args) {
  if (args === undefined || args === null || args === '') return true;
  if (typeof args !== 'object') return false;
  if (Array.isArray(args)) return args.length === 0;
  return Object.keys(args).length === 0;
}

function pushCall(list, raw) {
  const call = normalizedCall(raw);
  if (!call) return;
  if (call.name === '' && isEmptyArgs(call.args)) return; // not a call: never consume a position
  list.push(call);
}

/** Calls carried inside `message.content[]` blocks or a `function_call` object. */
function contentCalls(data, list) {
  if (!data || typeof data !== 'object') return;
  const content = Array.isArray(data.content)
    ? data.content
    : Array.isArray(data.message?.content)
      ? data.message.content
      : null;
  for (const block of content ?? []) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'tool_use' || block.type === 'tool_call' || block.type === 'function_call') {
      pushCall(list, block);
    } else if (block.tool_use) {
      pushCall(list, block.tool_use);
    } else if (block.tool_call) {
      pushCall(list, block.tool_call);
    }
  }
  if (data.function_call && typeof data.function_call === 'object') pushCall(list, data.function_call);
  if (data.message?.function_call && typeof data.message.function_call === 'object') {
    pushCall(list, data.message.function_call);
  }
}

/** Every tool call a single ledger record carries, in order (non-call records yield none). */
function callsOfRecord(record) {
  if (!record || typeof record !== 'object') return [];
  if (record.type === 'tool/result' || record.type === 'tool_result') return [];
  const data = record.data ?? {};
  if (record.type === 'tool/call' || record.type === 'tool_call' || record.type === 'tool-call') {
    const calls = [];
    pushCall(calls, data);
    return calls;
  }
  const calls = [];
  contentCalls(data, calls);
  return calls;
}

/**
 * Every tool call recorded after `index` (exclusive), in the actual chronological order.
 * Names and inputs are normalised across the shapes harness versions write; a record that
 * carries no call (user text, assistant text, tool result, system note) never consumes a
 * position. When a ledger writes canonical `tool/call` records, those are the positions;
 * otherwise calls nested in `message.content[]` / `function_call` are used, so the same call
 * is never counted twice.
 */
export function toolCallsAfter(records, index) {
  const direct = [];
  const nested = [];
  for (let i = Math.max(0, index + 1); i < records.length; i += 1) {
    const record = records[i];
    if (!record || typeof record !== 'object') continue;
    const calls = callsOfRecord(record);
    if (calls.length === 0) continue;
    if (record.type === 'tool/call' || record.type === 'tool_call' || record.type === 'tool-call') direct.push(...calls);
    else nested.push(...calls);
  }
  return direct.length > 0 ? direct : nested;
}

/** Same, but the whole ledger (a rule pack loaded once per session stays loaded). */
export function allToolCalls(records) {
  const calls = [];
  for (const record of records ?? []) calls.push(...callsOfRecord(record));
  return calls;
}

/**
 * Which rule packs this session has actually opened: the `skill` tool, or a direct read of
 * `.dsh/skills/<name>/SKILL.md`. Both are observable; "the model says it read it" is not.
 */
export function loadedSkills(records) {
  const names = new Set();
  for (const call of allToolCalls(records)) {
    const raw = argsText(call.args);
    if (/^skill$/i.test(call.name)) {
      // JSON puts the quote between the key and the colon: {"name":"java-springboot"}.
      const named =
        /\bname\b["']?\s*[:=]\s*["']([\w./-]+)["']/.exec(raw) ??
        /\bskill\b["']?\s*[:=]\s*["']([\w./-]+)["']/.exec(raw) ??
        /^\/?skill\s+([\w./-]+)/.exec(raw);
      if (named) names.add(named[1].split('/').pop());
      continue;
    }
    if (/^(read|Read)$/.test(call.name)) {
      const matched = /([\w.-]+)[/\\]SKILL\.md/.exec(raw);
      if (matched && /\.dsh[/\\]skills/.test(raw)) names.add(matched[1]);
    }
  }
  return names;
}

/**
 * True when the human has said `flow off` more recently than `flow on`. Model text does not count.
 *
 * Two ways the naive latch opened a gate the human had not opened:
 *
 * - **A prohibition is not an order.** `不要关闭流程门禁` and `别跳过流程` matched the off phrase and turned the
 *   gate *off*: the human forbids the escape and the escape happens. Dropping the match was not enough — after a
 *   `flow off`, "don't close the gate" *is* the request to close it back, so a negated off phrase now feeds the
 *   **on** side and can cancel an earlier escape. A negated *on* phrase (`不要走流程`) is still left alone on
 *   purpose: reading it as "off" would be the same prohibition-opens-the-gate mistake one level over, and
 *   ignoring it can only preserve a state the human set deliberately.
 * - **One message can hold both phrases.** Comparing record indexes made `走流程，算了还是跳过流程` a tie, read as
 *   "on". The ordering key is now the offset inside the message, so the last thing said wins.
 */
const NEGATOR =
  /n't|\b(?:not|never|no longer)\b|(?:不需要|不要|不用|不必|无需|禁止|不准|不可以|不能|不是|并非|没有|勿|别)\s*$/i;
const MESSAGE_SPAN = 1e6;

/**
 * Highest `recordNumber * span + offset` of a match whose negation status equals `negated`, or -1;
 * `re` must carry the `g` flag. The record number dominates because one message is always shorter
 * than one span, so "said later" outranks "said further into the same message".
 */
function spokenKey(re, text, recordIndex, negated) {
  let best = -1;
  re.lastIndex = 0;
  for (let match = re.exec(text); match !== null; match = re.exec(text)) {
    if (match[0] === '') {
      re.lastIndex += 1;
      continue;
    }
    const before = text.slice(Math.max(0, match.index - 12), match.index);
    if (NEGATOR.test(before) !== negated) continue;
    best = Math.max(best, recordIndex * MESSAGE_SPAN + match.index);
  }
  return best;
}

export function escapeActive(records, phrases = {}) {
  const offRe = new RegExp(`\\bflow\\s+off\\b|${phrases.off ?? '关闭流程门禁|跳过流程'}`, 'gi');
  const onRe = new RegExp(`\\bflow\\s+on\\b|${phrases.on ?? '开启流程门禁|走流程'}`, 'gi');
  let off = -1;
  let on = -1;
  records.forEach((record, index) => {
    if (!isHumanMessage(record)) return;
    const text = humanBodyOf(record);
    if (text === '') return;
    off = Math.max(off, spokenKey(offRe, text, index, false));
    on = Math.max(on, spokenKey(onRe, text, index, false), spokenKey(offRe, text, index, true));
  });
  return off > on;
}

/**
 * What the current turn has already spent: tool calls, plus an order-of-magnitude estimate of the
 * text it has pulled into the conversation.
 *
 * Why an estimate and not the real number: the ledger records what was *exchanged*, not what the
 * provider billed, and reasoning tokens are not persisted. `chars / 3.4` is a mixed CJK/ASCII
 * approximation good enough to separate "this turn is fine" from "this turn has read forty files",
 * and every consumer must print it as an estimate. The call count next to it is exact.
 * @returns {{calls: number, chars: number, tokens: number}}
 */
export function turnUsage(records) {
  const start = lastHumanIndex(records);
  let calls = 0;
  let chars = 0;
  for (let i = Math.max(0, start + 1); i < records.length; i += 1) {
    const record = records[i];
    if (record.type === 'tool/call') {
      calls += 1;
      continue;
    }
    if (record.type === 'tool/result' || record.type === 'assistant/message') {
      chars += textOfContent(record.data?.message?.content).length;
    }
  }
  return { calls, chars, tokens: Math.round(chars / 3.4) };
}

/**
 * The one unit alternation every quantity parse uses. Exported so a caller can build its own
 * matcher from the same vocabulary instead of duplicating the list: 次/回/条/个/项/步/轮
 * (counts), 工具调用/次调用/调用/calls/call/x/times, tokens/token (token counts) and the
 * scale markers 万/千/亿/k/K/m/M.
 */
export const QUANTITY_UNIT =
  '工具调用|次调用|times?|calls?|tokens?|call|token|次|回|条|个|项|步|轮|万|千|亿|[kKmM]|[x×]';

const QUANTITY_SCALE = { 万: 1e4, 千: 1e3, 亿: 1e8, k: 1e3, m: 1e6 };
const QUANTITY_CANON = {
  次: 'times',
  回: 'times',
  条: 'items',
  个: 'items',
  项: 'items',
  步: 'steps',
  轮: 'rounds',
  工具调用: 'calls',
  次调用: 'calls',
  调用: 'calls',
  call: 'calls',
  calls: 'calls',
  x: 'times',
  '×': 'times',
  times: 'times',
  time: 'times',
  token: 'tokens',
  tokens: 'tokens',
};

// Full-width digits/spaces and CJK dot are normalised before matching; the unit must end a
// token so "3kg" is not read as "3k". Built from QUANTITY_UNIT: no second alternation.
const QUANTITY_RE = new RegExp(`([0-9]+(?:\\.[0-9]+)?)\\s*(${QUANTITY_UNIT})(?![A-Za-z0-9])`, 'i');

/**
 * Parse the first "number + unit" phrase in `text` (次, 回, 条, tokens, k, 万, 工具调用, a
 * full-width １２３, "x times", …). Returns `{value, number, unit, scale, text}` where
 * `value` is the scaled number (`12k` → 12000, `5万` → 50000) and `unit` the canonical group;
 * `null` when nothing matches. Never throws.
 * @returns {{value: number, number: number, unit: string, scale: number, text: string}|null}
 */
export function parseQuantity(text) {
  try {
    if (typeof text !== 'string' || text === '') return null;
    const normalized = text
      .replace(/\u3000/g, ' ')
      .replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0))
      .replace(/．/g, '.');
    const match = QUANTITY_RE.exec(normalized);
    if (!match) return null;
    const number = Number(match[1]);
    if (!Number.isFinite(number)) return null;
    const rawUnit = match[2];
    const key = rawUnit.toLowerCase();
    const scale = QUANTITY_SCALE[key] ?? QUANTITY_SCALE[rawUnit] ?? 1;
    const unit = QUANTITY_CANON[key] ?? QUANTITY_CANON[rawUnit] ?? key;
    return { value: number * scale, number, unit, scale, text: match[0] };
  } catch {
    return null;
  }
}

/** How many times a hook point already denied during the current turn (loop guard for Stop). */
export function denialsThisTurn(records, point) {
  const start = lastHumanIndex(records);
  let count = 0;
  for (let i = Math.max(0, start + 1); i < records.length; i += 1) {
    const record = records[i];
    if (record.type !== 'hook/result') continue;
    if (record.data?.point !== point) continue;
    if (record.data?.decision === 'deny' || record.data?.decision === 'block') count += 1;
  }
  return count;
}
