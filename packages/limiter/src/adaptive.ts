import type { AdmitRequest, AdmitResult, Limiter } from './types';
import { EpochClock } from './epoch';
import { AdaptivePlanner, type AdaptiveConfig } from './adaptivePlanner';

export type { AdaptiveConfig } from './adaptivePlanner';

interface TenantState { used: number; borrowed: number; arrivals: number; credit: number }

/**
 * Demand-aware adaptive limiter (single process).
 *  1. Guarantee: a tenant is always admitted up to its guaranteed rate.
 *  2. Borrowing: capacity the others are not predicted to use is a shared pool;
 *     tenants above their guarantee share it by weighted max-min fairness.
 *  3. Reclamation: borrowing never touches the protected part of another tenant's
 *     guarantee, and estimates jump up the moment demand returns, so a returning
 *     tenant is whole again within two epochs (its first epoch gets the reserve).
 */
export class AdaptiveLimiter implements Limiter {
  readonly name = 'adaptive';
  private clock: EpochClock;
  private plan: AdaptivePlanner;
  private s = new Map<string, TenantState>();
  private admittedTotal = 0;

  constructor(cfg: AdaptiveConfig) {
    this.plan = new AdaptivePlanner(cfg);
    this.clock = new EpochClock(this.plan.epochMs);
    for (const id of this.plan.ids()) this.ensure(id);
  }

  private ensure(id: string): TenantState {
    let t = this.s.get(id);
    if (!t) {
      this.plan.ensure(id);
      t = { used: 0, borrowed: 0, arrivals: 0, credit: this.plan.g(id) };
      this.s.set(id, t);
    }
    return t;
  }

  private roll(epochs: number) {
    for (let k = 0; k < Math.min(epochs, 50); k++) {
      const arrivals = new Map<string, number>();
      for (const [id, t] of this.s) if (t.arrivals > 0) arrivals.set(id, t.arrivals);
      this.plan.endEpoch(arrivals);
      for (const [id, t] of this.s) {
        // Guarantee credit: fractional tokens per epoch carry over (at most one extra token),
        // so a guarantee of 2.5 tokens per epoch delivers 2.5 on average, not 2.
        const G = this.plan.g(id);
        t.credit = Math.min(t.credit + G, G + 1);
        t.used = 0; t.borrowed = 0; t.arrivals = 0;
      }
    }
    this.admittedTotal = 0;
  }

  /** Tokens that other tenants may still claim as their guarantee this epoch. */
  private protectedFor(exclude: string): number {
    let p = 0;
    for (const [id, t] of this.s) if (id !== exclude) p += Math.max(0, this.plan.protect(id) - t.used);
    return p;
  }

  async admit(req: AdmitRequest): Promise<AdmitResult> {
    const now = req.now ?? Date.now();
    const cost = req.cost ?? 1;
    const crossed = this.clock.advance(now);
    if (crossed > 0) this.roll(crossed);

    const t = this.ensure(req.tenantId);
    t.arrivals += cost;

    if (t.credit + 1e-9 >= cost) {
      t.credit -= cost; t.used += cost; this.admittedTotal += cost;
      return { allowed: true, retryAfterMs: 0, reason: 'ok' };
    }
    const fits = this.admittedTotal + this.protectedFor(req.tenantId) + cost <= this.plan.perEpoch + 1e-9;
    if (fits && t.borrowed + cost <= this.plan.borrowCap(req.tenantId) + 1e-9) {
      t.used += cost; t.borrowed += cost; this.admittedTotal += cost;
      return { allowed: true, retryAfterMs: 0, reason: 'ok' };
    }
    return { allowed: false, retryAfterMs: this.clock.epochMs, reason: 'rate-limited' };
  }
}
