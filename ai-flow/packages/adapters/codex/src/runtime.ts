import type { AdapterCapabilities } from '@ai-flow/core/contracts';

// Capability declaration only. New host claims require a tested Codex interface.
export const capabilities: Readonly<AdapterCapabilities> = Object.freeze({
  interceptToolCalls: false, blockToolCalls: false, injectInstructions: true,
  inspectSession: false, inspectTokenUsage: false, triggerCompaction: false,
  controlTurn: false, manageSubagents: true,
});

export class CodexAdapter {
  ['readonly'] = { id: 'codex', capabilities };
  getCapabilities() { return capabilities; }
  async initialize() {}
  async dispose() {}
}
