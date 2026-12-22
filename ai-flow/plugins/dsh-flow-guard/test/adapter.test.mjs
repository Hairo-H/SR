/**
 * Adapter tests for @local/dsh-flow-guard.
 *
 * These prove the adaptation layer only: payload shape, decision mapping, the
 * real child-process path, and listener gating. They do NOT prove the host has
 * mounted the plugin — that requires a host restart and a live denial.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, buildPayload, decide, runGuard } from '../index.mjs'

const FAKE_ENTRY = `import { readFileSync } from 'node:fs'
const raw = readFileSync(0, 'utf8')
const payload = raw ? JSON.parse(raw) : {}
if (payload.tool_name === 'pwsh' && String(payload.tool_input?.command ?? '').includes('git tag')) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: 'G1/G6: tagging without verbatim authorization',
    },
  }))
} else {
  process.stdout.write('{}')
}
`

function entryFile() {
  const dir = mkdtempSync(join(tmpdir(), 'flow-guard-'))
  const file = join(dir, 'entry.mjs')
  writeFileSync(file, FAKE_ENTRY, 'utf8')
  return file
}

test('buildPayload uses the Claude-Code field names the guard already reads', () => {
  const payload = buildPayload(
    { name: 'pwsh', arguments: { command: 'git tag --list' } },
    'E:\\work\\demo',
    'session-1',
  )
  assert.equal(payload.hook_event_name, 'PreToolUse')
  assert.equal(payload.tool_name, 'pwsh')
  assert.deepEqual(payload.tool_input, { command: 'git tag --list' })
  assert.equal(payload.cwd, 'E:\\work\\demo')
  assert.equal(payload.session_id, 'session-1')
})

test('decide maps the guard answer to allow / deny', () => {
  assert.equal(decide('{}', 0).kind, 'allow')
  assert.equal(decide('', 0).kind, 'allow')
  assert.equal(decide('not json', 0).kind, 'allow')

  const denied = decide(JSON.stringify({
    hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'blocked by G5' },
  }), 0)
  assert.equal(denied.kind, 'deny')
  assert.equal(denied.reason, 'blocked by G5')

  assert.equal(decide('', 2).kind, 'deny')
})

test('runGuard talks to a real child process', async () => {
  const entry = entryFile()
  const deny = await runGuard(entry, buildPayload({ name: 'pwsh', arguments: { command: 'git tag --list' } }, '.'))
  assert.equal(deny.kind, 'ran')
  assert.equal(decide(deny.stdout, deny.code).kind, 'deny')

  const allow = await runGuard(entry, buildPayload({ name: 'pwsh', arguments: { command: 'node turn-close.mjs' } }, '.'))
  assert.equal(decide(allow.stdout, allow.code).kind, 'allow')
})

test('the listener gates only listed tools and denies through the waterfall', async () => {
  const listeners = []
  const ctx = { on: (event, handler) => { listeners.push([event, handler]) } }
  apply(ctx, { entry: entryFile() })
  assert.equal(listeners.length, 1)
  const [event, listener] = listeners[0]
  assert.equal(event, 'tools/pre-execute')

  let nextCalled = false
  const next = () => { nextCalled = true; return { kind: 'allow' } }

  const untouched = await listener({ name: 'read', arguments: {} }, next)
  assert.equal(nextCalled, true)
  assert.equal(untouched.kind, 'allow')

  nextCalled = false
  const denied = await listener({ name: 'pwsh', arguments: { command: 'git tag --list' } }, next)
  assert.equal(nextCalled, false)
  assert.equal(denied.kind, 'deny')
  assert.equal(denied.info.code, 'AI_FLOW_GATE')
  assert.match(denied.reason, /G1\/G6/)
})

test('a missing entry fails open instead of wedging the session', async () => {
  let nextCalled = false
  const ctx = { on: (_event, handler) => handler }
  const handler = apply(ctx, {}) // no entry configured
  assert.equal(handler, undefined)
  const withBadEntry = { on: (_event, h) => { withBadEntry.h = h } }
  apply(withBadEntry, { entry: join(tmpdir(), 'definitely-missing-entry.mjs'), timeoutMs: 2000 })
  const verdict = await withBadEntry.h({ name: 'pwsh', arguments: {} }, () => { nextCalled = true; return { kind: 'allow' } })
  assert.equal(nextCalled, true)
  assert.equal(verdict.kind, 'allow')
})
