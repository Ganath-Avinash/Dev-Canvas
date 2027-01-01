import type { MessageClass } from '@dev-canvas/shared';

export interface AdmitRequest {
  tenantId: string;
  class: MessageClass;
  /** Tokens this message costs. Defaults to 1. */
  cost?: number;
  /** Clock override in ms (tests and simulations). */
  now?: number;
}

export interface AdmitResult {
  allowed: boolean;
  retryAfterMs: number;
  reason: 'ok' | 'rate-limited';
}

/** Every algorithm (token bucket, sliding window, max-min, adaptive) implements this. */
export interface Limiter {
  readonly name: string;
  admit(req: AdmitRequest): Promise<AdmitResult>;
}
