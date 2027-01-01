import type { AdmitRequest, AdmitResult, Limiter } from './types';

export interface SlidingWindowConfig {
  windowMs: number;
  /** Max tokens a tenant may spend inside any window of windowMs. */
  limit: number;
  perTenantLimit?: Record<string, number>;
}

/** Exact sliding-window log per tenant. A time-window baseline: no borrowing, no guarantees. */
export class SlidingWindowLimiter implements Limiter {
  readonly name = 'sliding-window';
  private logs = new Map<string, { t: number; cost: number }[]>();
  private sums = new Map<string, number>();
  constructor(private cfg: SlidingWindowConfig) {}

  async admit(req: AdmitRequest): Promise<AdmitResult> {
    const now = req.now ?? Date.now();
    const cost = req.cost ?? 1;
    const limit = this.cfg.perTenantLimit?.[req.tenantId] ?? this.cfg.limit;
    const log = this.logs.get(req.tenantId) ?? [];
    let sum = this.sums.get(req.tenantId) ?? 0;
    while (log.length && log[0].t <= now - this.cfg.windowMs) sum -= log.shift()!.cost;
    let res: AdmitResult;
    if (sum + cost <= limit) {
      log.push({ t: now, cost });
      sum += cost;
      res = { allowed: true, retryAfterMs: 0, reason: 'ok' };
    } else {
      // The oldest entries must age out until enough budget frees up.
      let need = sum + cost - limit, wait = 0;
      for (const e of log) { need -= e.cost; wait = e.t + this.cfg.windowMs - now; if (need <= 0) break; }
      res = { allowed: false, retryAfterMs: Math.max(1, wait), reason: 'rate-limited' };
    }
    this.logs.set(req.tenantId, log);
    this.sums.set(req.tenantId, sum);
    return res;
  }
}
