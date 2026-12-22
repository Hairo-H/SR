import type { AgentEventType } from '@ai-flow/core/contracts';

const eventNames: Record<string, AgentEventType> = Object.freeze({
  PreToolUse: 'tool.before',
  PostToolUse: 'tool.after',
  UserPromptSubmit: 'user.prompt',
  Stop: 'turn.completed',
});

/** DSH-specific input shape ends here; command extraction stays in the host adapter. */
export function normalizeDshPayload(payload: unknown, { projectRoot, command }: { projectRoot?: string; command: string }) {
  const source = (payload ?? {}) as Record<string, unknown>;
  const rawName = String(source.hook_event_name ?? source.hookEventName ?? '');
  const type = eventNames[rawName] ?? 'session.started';
  const input = (source.tool_input ?? source.toolInput ?? {}) as Record<string, unknown>;
  const labelOf = (option: unknown) => typeof option === 'string' ? option
    : String((option as Record<string, unknown> | null)?.label ?? (option as Record<string, unknown> | null)?.title
      ?? (option as Record<string, unknown> | null)?.value ?? '');
  const questions = Array.isArray(input?.questions) ? input.questions.map((question: Record<string, unknown> | null) => ({
    header: String(question?.header ?? ''),
    question: String(question?.question ?? ''),
    options: Array.isArray(question?.options) ? question.options.map(labelOf) : undefined,
  })) : undefined;
  return {
    type,
    occurredAt: new Date().toISOString(),
    sessionId: String(source.session_id ?? source.sessionId ?? 'dsh-unknown'),
    projectRoot,
    tool: type.startsWith('tool.') ? {
      name: String(source.tool_name ?? source.toolName ?? 'unknown'),
      path: input.path ?? input.file_path ?? input.file,
      command, questions, input,
    } : undefined,
    context: { cwd: source.cwd, rawEvent: rawName },
    source: { adapterId: 'dsh', rawEvent: rawName },
  };
}
