export const LEDGER_STORAGE_KEY = 'bossPilot.ledger.v1';
export const RUN_SETTINGS_KEY = 'bossPilot.settings.v1';
export const HELPER_BASE_URL = 'http://127.0.0.1:27831';
export const MIN_JOB_INTERVAL_MS = 1100;

export type RunPhase = 'idle' | 'preparing' | 'running' | 'paused' | 'stopping' | 'completed' | 'stopped' | 'error';

export interface Point {
  x: number;
  y: number;
}

export interface RunSettings {
  count: number;
  detailTimeoutMs: number;
  modalTimeoutMs: number;
  jobIntervalMs: number;
}

export interface RunStatus {
  phase: RunPhase;
  total: number;
  delivered: number;
  skipped: number;
  failed: number;
  processed: number;
  consecutiveFailures: number;
  message: string;
  currentTitle?: string;
  startedAt?: number;
  endedAt?: number;
}

export interface StoredJob {
  id: string;
  title: string;
  status: 'pending' | 'delivered';
  updatedAt: string;
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface NativeState {
  cursor: Point;
  hwnd: number;
  screen: Rect;
  client: Rect;
}

export const DEFAULT_RUN_SETTINGS: RunSettings = {
  count: 3,
  detailTimeoutMs: 12000,
  modalTimeoutMs: 7000,
  jobIntervalMs: MIN_JOB_INTERVAL_MS,
};

export function sanitizeSettings(input: Partial<RunSettings> | null | undefined): RunSettings {
  const raw = input && typeof input === 'object' ? input : {};
  const count = Number.isFinite(Number(raw.count)) ? Math.max(1, Math.min(50, Math.trunc(Number(raw.count)))) : DEFAULT_RUN_SETTINGS.count;
  const bounded = (value: unknown, fallback: number, min: number, max: number): number => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
  };
  return {
    count,
    detailTimeoutMs: bounded(raw.detailTimeoutMs, DEFAULT_RUN_SETTINGS.detailTimeoutMs, 2000, 30000),
    modalTimeoutMs: bounded(raw.modalTimeoutMs, DEFAULT_RUN_SETTINGS.modalTimeoutMs, 1000, 20000),
    jobIntervalMs: bounded(raw.jobIntervalMs, DEFAULT_RUN_SETTINGS.jobIntervalMs, MIN_JOB_INTERVAL_MS, 5000),
  };
}

export function isActivePhase(phase: RunPhase): boolean {
  return phase === 'preparing' || phase === 'running' || phase === 'paused' || phase === 'stopping';
}

export interface StartReadiness {
  pageReady: boolean;
  contentReady: boolean;
  helperReady: boolean;
  active: boolean;
  busy: boolean;
}

export function canStartTask(input: StartReadiness): boolean {
  return input.pageReady && input.contentReady && input.helperReady && !input.active && !input.busy;
}
