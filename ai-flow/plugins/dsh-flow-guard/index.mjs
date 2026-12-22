/**
 * @local/dsh-flow-guard — DSH-native interception for the ai-flow gate.
 *
 * Why this exists: this host has no Claude-Code hook dispatcher. `PreToolUse`,
 * `tool_name` and `permissionDecision` appear nowhere in the shipped bundle, so
 * a `hooks.json` row (and the `@deepseek-ai/dsh-hooks-claude-code` bridge named
 * in older profiles) never runs. The host's real interception surface is the
 * `tools/pre-execute` waterfall, which decides allow / deny / ask.
 *
 * This plugin adapts that surface to the guard contract that already exists: it
 * builds a Claude-Code-shaped payload, runs the machine entry (`entry.mjs`, which
 * locates the project's `flow-guard.mjs`), and maps the answer back to the
 * waterfall. Gate semantics live in `flow-guard.mjs` and are not duplicated here.
 *
 * Fail-open is deliberate: a broken adapter must never wedge the workspace. It is
 * fail-open *loudly* — every failure is logged to stderr once per signature.
 */
import { spawn } from 'node:child_process'

export const name = 'dsh-flow-guard'
export const inject = ['tools']

const DEFAULTS = {
  entry: '',
  timeoutMs: 8000,
  tools: [
    'pwsh', 'bash', 'shell', 'cmd',
    'write', 'edit', 'apply_patch', 'multi_edit', 'notebook_edit', 'str_replace_editor',
  ],
}

/** Build the Claude-Code PreToolUse payload the guard already understands. */
export function buildPayload(exec, cwd, sessionId) {
  const toolName = String(exec?.name ?? '')
  return {
    hook_event_name: 'PreToolUse',
    session_id: sessionId ?? undefined,
    // The guard's matchers are Claude-Code tool names; DSH's names already line up
    // for the gated set (pwsh/bash/write/edit), so no renaming table is needed.
    tool_name: toolName,
    tool_input: exec?.arguments ?? exec?.input ?? {},
    cwd: cwd ?? undefined,
  }
}

/** Map the guard's stdout/exit code to a pre-execute decision. */
export function decide(stdout, exitCode) {
  const text = String(stdout ?? '').trim()
  if (text === '') {
    // exit 2 is the guard's "refuse, message on stderr" channel.
    return exitCode === 2 ? { kind: 'deny', reason: 'ai-flow guard refused this call (no reason text)' } : { kind: 'allow' }
  }
  let parsed
  try { parsed = JSON.parse(text) } catch { return { kind: 'allow' } }

  const hook = parsed?.hookSpecificOutput ?? {}
  const decision = hook.permissionDecision ?? parsed?.permissionDecision
  const reason = hook.permissionDecisionReason ?? parsed?.reason ?? parsed?.message ?? ''

  if (decision === 'deny' || decision === 'block') {
    return { kind: 'deny', reason: String(reason || 'ai-flow guard refused this call') }
  }
  if (decision === 'ask') return { kind: 'deny', reason: String(reason || 'ai-flow guard requires a decision this host cannot prompt for') }
  return { kind: 'allow' }
}

/** Run the machine entry with the payload on stdin. Never throws. */
export function runGuard(entry, payload, timeoutMs = DEFAULTS.timeoutMs) {
  return new Promise((resolve) => {
    let out = ''
    let err = ''
    let settled = false
    const done = (result) => { if (!settled) { settled = true; resolve(result) } }
    let child
    try {
      child = spawn(process.execPath, [entry], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    } catch (error) {
      return done({ kind: 'error', error })
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      done({ kind: 'error', error: new Error(`guard timed out after ${timeoutMs}ms`) })
    }, timeoutMs)
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('error', (error) => { clearTimeout(timer); done({ kind: 'error', error }) })
    child.on('close', (code) => {
      clearTimeout(timer)
      done({ kind: 'ran', stdout: out, stderr: err, code: code ?? 0 })
    })
    try {
      child.stdin.end(JSON.stringify(payload))
    } catch (error) {
      clearTimeout(timer)
      done({ kind: 'error', error })
    }
  })
}

export function apply(ctx, config) {
  const options = { ...DEFAULTS, ...(config ?? {}) }
  const gated = new Set(options.tools)
  const reported = new Set()
  const warnOnce = (signature, message) => {
    if (reported.has(signature)) return
    reported.add(signature)
    console.warn(`[dsh-flow-guard] ${message}`)
  }

  if (!options.entry) {
    warnOnce('no-entry', 'no `entry` configured — the gate is installed but inert')
    return
  }

  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!gated.has(String(exec?.name ?? ''))) return next()

    const cwd = exec?.agent?.session?.header?.cwd
    const payload = buildPayload(exec, cwd, exec?.agent?.session?.header?.id)
    const result = await runGuard(options.entry, payload, options.timeoutMs)

    if (result.kind === 'error') {
      warnOnce(String(result.error?.message ?? result.error), `guard failed open: ${result.error?.message ?? result.error}`)
      return next()
    }
    const verdict = decide(result.stdout, result.code)
    if (verdict.kind === 'deny') {
      return {
        kind: 'deny',
        reason: verdict.reason,
        info: { name: payload.tool_name, code: 'AI_FLOW_GATE', reason: verdict.reason },
      }
    }
    return next()
  }, { prepend: true })
}
