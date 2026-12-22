// krita-gate — decide whether the Krita MCP server should be mounted for this turn.
//
// Why this exists: a mounted MCP server ships its tool schemas in EVERY model
// request. Krita contributes 13 tools ~= 5,705 tokens per call, paid whether or
// not an image is ever touched (measured: 8,648 tokens with 32 tools, 14,652
// with 48). The tool catalogue is fixed at the request boundary, so the decision
// has to be made BEFORE the first model call of the turn. Flipping it in the
// middle of a session also drops the cached prompt prefix once, which can cost
// more than the tokens it saves: switch per session, never per message.
//
// Naming note: nothing in this file is called rd / rm / del / ri / mv / cp.
// Those are the Windows one-letter aliases that destroy directories when a shell
// tool sees them in the wrong place; a helper named "rd" is an accident waiting
// to happen. Full words only (findBlock, readLines, writePatch).
//
// Usage:
//   node krita-gate.mjs detect "帮我把这张图抠一下"   -> on | maybe | off (never writes)
//   node krita-gate.mjs detect --stdin               -> same, text from stdin
//   node krita-gate.mjs status                       -> is Krita mounted right now?
//   node krita-gate.mjs on | off                     -> edit the profile patch (idempotent, .bak)
//
// Flags: --patch <file> (default $DSH_HOME/profiles/desktop/cordis.patch.yml)
//        --json  --quiet  --root <dir> (accepted, unused)  --help

import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { runCli } from './_common.mjs';

const BLOCK_ID = 'mcp-krita';

// Words that mean pixels must be produced or changed: mount Krita.
const STRONG = [
  '抠图', '抠一下', '抠出', '抠掉', '修图', '画图', '画一张', '画个', '上色', '填色',
  '线稿', '描线', '插画', '立绘', '图层', '蒙版', '选区', '笔刷', '去背景', '透明背景',
  '调色', '序列帧', '精灵表', '拆图', '合并图层', '补图', '去水印', '重绘', '矢量图',
  'krita', 'cutout', 'cut out', 'matte', 'matting', 'retouch', 'inpaint', 'lineart',
  'line art', 'sprite', 'tileset', 'vectorize', 'paint', 'sketch', 'draw', 'illustration',
  'brush', 'layer', 'mask', 'palette',
];

// Words that only mention an image: not enough to mount anything.
const WEAK = [
  '图片', '图像', '截图', '照片', '缩略图', '图标', '像素', '分辨率', '长图', '海报',
  'image', 'picture', 'photo', 'screenshot', 'thumbnail', 'icon', 'png', 'jpg', 'jpeg',
  'webp', 'svg', 'gif',
];

// Words that cancel the above.
const NEGATE = [
  '不用krita', '不用 krita', '不要用krita', '不要用 krita', '别用krita', '别用 krita',
  '不需要krita', '不需要 krita', '不用画', '不用改图', 'no krita', 'without krita',
  "don't use krita",
];

export function classify(text) {
  const body = String(text || '').toLowerCase();
  const hits = (list) => list.filter((word) => body.includes(word));
  const negated = hits(NEGATE);
  if (negated.length) {
    return { intent: 'off', matched: negated, why: 'the text says Krita / painting is not wanted' };
  }
  const strong = hits(STRONG);
  if (strong.length) {
    return { intent: 'on', matched: strong, why: 'the text asks for pixels to be produced or changed' };
  }
  const weak = hits(WEAK);
  if (weak.length) {
    return { intent: 'maybe', matched: weak, why: 'the text mentions an image; ask whether it must be edited or only looked at' };
  }
  return { intent: 'off', matched: [], why: 'no image work in the text' };
}

export function defaultPatch() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  return join(home, 'profiles', 'desktop', 'cordis.patch.yml');
}

function indentOf(line) {
  return line.length - line.trimStart().length;
}

function readLines(file) {
  if (!existsSync(file)) return null;
  return readFileSync(file, 'utf8').split(/\r?\n/);
}

// The `- id: mcp-krita` row and everything indented under it.
export function findBlock(lines) {
  const start = lines.findIndex((line) => /^\s*-\s+id:\s*mcp-krita\s*$/.test(line));
  if (start < 0) return null;
  const base = indentOf(lines[start]);
  let end = start + 1;
  for (; end < lines.length; end += 1) {
    const line = lines[end];
    if (!line.trim()) continue;
    if (indentOf(line) < base) break;
    if (indentOf(line) === base && /^\s*-\s+/.test(line)) break;
  }
  return { start, end, base };
}

function disabledAt(lines, block) {
  for (let at = block.start + 1; at < block.end; at += 1) {
    if (/^\s*disabled:\s*\S/.test(lines[at])) return at;
  }
  return -1;
}

function valueOf(line) {
  return line.replace(/^\s*disabled:\s*/, '').trim();
}

export function mountState(file) {
  const lines = readLines(file);
  if (!lines) return { file, found: false, mounted: null, reason: 'patch file not found' };
  const block = findBlock(lines);
  if (!block) return { file, found: false, mounted: null, reason: `no "- id: ${BLOCK_ID}" row` };
  const at = disabledAt(lines, block);
  if (at < 0) return { file, found: true, mounted: true, reason: 'mounted (block has no disabled flag)' };
  const value = valueOf(lines[at]);
  return { file, found: true, mounted: value !== 'true', reason: `block says disabled: ${value}` };
}

export function setMounted(file, want) {
  const lines = readLines(file);
  if (!lines) throw new Error(`patch file not found: ${file}`);
  const block = findBlock(lines);
  if (!block) throw new Error(`no "- id: ${BLOCK_ID}" row in ${file}`);
  const at = disabledAt(lines, block);
  const mounted = !(at >= 0 && valueOf(lines[at]) === 'true');
  if (want === mounted) return { file, changed: false, mounted };

  if (want) {
    const value = valueOf(lines[at]);
    if (value !== 'true' && value !== 'false') {
      throw new Error(`cannot re-enable by flag: the block says "disabled: ${value}", which is computed; edit it by hand`);
    }
    lines.splice(at, 1);
  } else {
    let nameAt = -1;
    for (let i = block.start + 1; i < block.end; i += 1) {
      if (/^\s*name:\s*\S/.test(lines[i])) {
        nameAt = i;
        break;
      }
    }
    if (nameAt < 0) throw new Error(`no "name:" row inside the ${BLOCK_ID} block in ${file}`);
    lines.splice(nameAt + 1, 0, `${' '.repeat(indentOf(lines[nameAt]))}disabled: true`);
  }

  copyFileSync(file, `${file}.bak`);
  writeFileSync(file, lines.join('\n'), 'utf8');
  return { file, changed: true, mounted: want, backup: `${file}.bak` };
}

function readStdin() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

export function run(argv = []) {
  const flags = argv.filter((a) => a.startsWith('--'));
  const words = argv.filter((a) => !a.startsWith('--'));
  const json = flags.includes('--json');
  const quiet = flags.includes('--quiet');
  const patchFlag = argv.indexOf('--patch');
  const file = resolve(patchFlag >= 0 && argv[patchFlag + 1] && !argv[patchFlag + 1].startsWith('--')
    ? argv[patchFlag + 1]
    : defaultPatch());
  const command = words[0] || 'status';

  if (command === 'detect') {
    const text = flags.includes('--stdin') ? readStdin() : words.slice(1).join(' ');
    const verdict = classify(text);
    if (json) {
      console.log(JSON.stringify(verdict));
    } else if (!quiet) {
      console.log(`${verdict.intent}: ${verdict.why}`);
      console.log(`matched: ${verdict.matched.length ? verdict.matched.join(', ') : '(none)'}`);
      if (verdict.intent === 'maybe') {
        console.log('ask: "is this image to be edited, or only looked at?" - looking only needs the read-image tool, not Krita');
      }
      console.log('reminder: decide before the first model call of the turn; switching mid-session drops the cached prefix once');
    }
    return verdict;
  }

  if (command === 'status') {
    const state = mountState(file);
    if (json) {
      console.log(JSON.stringify(state));
    } else {
      console.log(`mounted: ${state.mounted === null ? 'unknown' : state.mounted ? 'yes' : 'no'}`);
      console.log(`file: ${state.file}`);
      console.log(`reason: ${state.reason}`);
    }
    return state;
  }

  if (command === 'on' || command === 'off') {
    const result = setMounted(file, command === 'on');
    if (json) {
      console.log(JSON.stringify(result));
    } else if (!quiet) {
      console.log(`${result.changed ? 'changed' : 'unchanged'}: mounted=${result.mounted}`);
      console.log(`file: ${result.file}`);
      if (result.backup) console.log(`backup: ${result.backup}`);
      if (result.changed) console.log('note: takes effect on the next session - the running one keeps its tool list');
    }
    return result;
  }

  throw new Error(`unknown command: ${command}`);
}

run.help = () => 'Usage: node src/scripts/krita-gate.mjs <detect|status|on|off> [text] [--stdin] [--patch <file>] [--json] [--quiet]\n' +
  '\n' +
  '  detect  classify a human sentence -> on | off | maybe, and never write anything\n' +
  '  status  report whether the Krita MCP block is mounted in the profile patch\n' +
  '  on/off  mount or unmount it; idempotent, keeps a .bak, one block only\n' +
  '\n' +
  'Why detect runs first: a mounted server ships its tool schemas in every\n' +
  'request, so the catalogue must be decided BEFORE the first model call of the\n' +
  'turn. Flipping it inside a session drops the cached prefix once and can cost\n' +
  'more than it saves - switch per session, not per message.';

runCli(run, import.meta.url);
