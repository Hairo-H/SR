import type { AdapterCapabilities } from '@ai-flow/core/contracts';

// Documented hook support is separate from verified ADCP control strength.
export const capabilities: Readonly<AdapterCapabilities> = Object.freeze({
  interceptToolCalls: false, blockToolCalls: false, injectInstructions: true,
  inspectSession: false, inspectTokenUsage: false, triggerCompaction: false,
  controlTurn: false, manageSubagents: false,
});

export class ClaudeCodeAdapter {
  ['readonly'] = { id: 'claude-code', capabilities };
  getCapabilities() { return capabilities; }
  async initialize() {}
  async dispose() {}
}
