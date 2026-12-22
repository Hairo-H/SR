import type { AgentEvent, AgentEventType } from '@ai-flow/core/contracts';

const events: Record<string, AgentEventType> = {
  SessionStart: 'session.started', UserPromptSubmit: 'user.prompt',
  PreToolUse: 'tool.before', PostToolUse: 'tool.after', Stop: 'turn.completed',
};

export function normalizeClaudeCodeEvent(payload: unknown, { projectRoot }: { projectRoot?: string } = {}): AgentEvent | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const source = payload as Record<string, unknown>;
  const rawEvent = String(source.hook_event_name ?? '');
  const type = events[rawEvent];
  if (!type) return null;
  const input = source.tool_input && typeof source.tool_input === 'object' && !Array.isArray(source.tool_input)
    ? source.tool_input as Record<string, unknown> : {};
  const name = String(source.tool_name ?? 'unknown');
  return {
    type, occurredAt: new Date().toISOString(),
    sessionId: String(source.session_id ?? 'claude-code-unknown'), projectRoot,
    tool: type.startsWith('tool.') ? {
      name, path: typeof input.file_path === 'string' ? input.file_path : typeof input.path === 'string' ? input.path : undefined,
      command: (name === 'Bash' || name === 'PowerShell') && typeof input.command === 'string' ? input.command : undefined,
    } : undefined,
    context: { cwd: source.cwd },
    source: { adapterId: 'claude-code', rawEvent },
  };
}
