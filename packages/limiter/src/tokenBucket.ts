import type { AdmitRequest, AdmitResult, Limiter } from './types';

export interface TokenBucketConfig {
  /** Max burst size in tokens. */
  capacity: number;
  /** Tokens added per second. */
  refillPerSec: number;
}

interface Bucket { tokens: number; last: number }

/** Fixed per-tenant token bucket, in-memory. The simplest baseline. */
export class TokenBucketLimiter implements Limiter {
  readonly name = 'token-bucket';
  private buckets = new Map<string, Bucket>();
  constructor(private cfg: TokenBucketConfig) {}

  async admit(req: AdmitRequest): Promise<AdmitResult> {
    const now = req.now ?? Date.now();
    const cost = req.cost ?? 1;
    let b = this.buckets.get(req.tenantId);
    if (!b) {
      b = { tokens: this.cfg.capacity, last: now };
      this.buckets.set(req.tenantId, b);
    }
    const elapsed = Math.max(0, now - b.last) / 1000;
    b.tokens = Math.min(this.cfg.capacity, b.tokens + elapsed * this.cfg.refillPerSec);
    b.last = now;
    if (b.tokens >= cost) {
      b.tokens -= cost;
      return { allowed: true, retryAfterMs: 0, reason: 'ok' };
    }
    const retryAfterMs = Math.ceil(((cost - b.tokens) / this.cfg.refillPerSec) * 1000);
    return { allowed: false, retryAfterMs, reason: 'rate-limited' };
  }
}
