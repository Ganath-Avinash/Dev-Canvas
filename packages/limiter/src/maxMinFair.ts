import type { AdmitRequest, AdmitResult, Limiter } from './types';
import { EpochClock } from './epoch';
import { waterFill } from './fairness';

export interface MaxMinConfig {
  /** Total capacity across all tenants, tokens per second. */
  capacityPerSec: number;
  epochMs?: number;
}

/**
 * Max-min fair baseline. Each epoch the capacity is water-filled across tenants
 * according to the demand they showed in the previous epoch. Fair among the active,
 * but it has no guaranteed minimum: a tenant that was idle last epoch gets nothing
 * until the next one. That is the weakness the adaptive limiter targets.
 */
export class MaxMinFairLimiter implements Limiter {
  readonly name = 'max-min-fair';
  private clock: EpochClock;
  private perEpoch: number;
  private demand = new Map<string, number>();
  private alloc = new Map<string, number>();
  private used = new Map<string, number>();
  private known = new Set<string>();

  constructor(cfg: MaxMinConfig) {
    const e = cfg.epochMs ?? 100;
    this.clock = new EpochClock(e);
    this.perEpoch = cfg.capacityPerSec * (e / 1000);
  }

  private roll() {
    const ids = [...this.known];
    const a = waterFill(this.perEpoch, ids.map((id) => this.demand.get(id) ?? 0));
    this.alloc.clear();
    ids.forEach((id, i) => this.alloc.set(id, a[i]));
    this.demand.clear();
    this.used.clear();
  }

  async admit(req: AdmitRequest): Promise<AdmitResult> {
    const now = req.now ?? Date.now();
    const cost = req.cost ?? 1;
    const crossed = this.clock.advance(now);
    if (crossed > 0) {
      this.roll();
      if (crossed > 1) this.roll(); // a fully idle epoch in between: demand is zero everywhere
    }
    const id = req.tenantId;
    this.known.add(id);
    this.demand.set(id, (this.demand.get(id) ?? 0) + cost);
    // A tenant we have never allocated for gets an equal share until the next epoch.
    const allowance = this.alloc.get(id) ?? this.perEpoch / this.known.size;
    const used = this.used.get(id) ?? 0;
    if (used + cost <= allowance + 1e-9) {
      this.used.set(id, used + cost);
      return { allowed: true, retryAfterMs: 0, reason: 'ok' };
    }
    return { allowed: false, retryAfterMs: this.clock.epochMs, reason: 'rate-limited' };
  }
}
