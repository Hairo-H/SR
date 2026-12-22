import type { AdapterCapabilities } from '@ai-flow/core/contracts';
export declare const capabilities: Readonly<AdapterCapabilities>;
export declare class ClaudeCodeAdapter {
    ['readonly']: {
        id: string;
        capabilities: Readonly<AdapterCapabilities>;
    };
    getCapabilities(): Readonly<AdapterCapabilities>;
    initialize(): Promise<void>;
    dispose(): Promise<void>;
}
