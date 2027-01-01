import type { AdmitRequest, AdmitResult, Limiter } from './types';
import { EpochClock } from './epoch';
import { waterFill } from './fairness';

export interface AdaptiveConfig {
  /** Total capacity across all tenants, tokens per second. */
  capacityPerSec: number;
  /** Guaranteed rate per tenant, tokens per second. Their sum must not exceed capacity. */
  guarantees: Record<string, number>;
  epochMs?: number;
  /** EWMA weight of the latest epoch when demand is falling. Demand rises instantly (burst detector). */
  alpha?: number;
  /** Multiplier on estimated demand so a growing tenant is not throttled by a stale estimate. */
  headroom?: number;
  /**
   * Fraction of an idle tenant's guarantee that stays protected from borrowers.
   * It bounds reclamation: a returning tenant gets this share in its first epoch
   * and its full guarantee from the next epoch on.
   */
  reserveFraction?: number;
}

interface TenantState { used: number; borrowed: number; arrivals: number; ewma: number; est: number; credit: number }

/**
 * Demand-aware adaptive limiter.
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
  private alpha: number;
  private headroom: number;
  private reserve: number;
  private perEpoch: number;
  private g = new Map<string, number>(); // guarantee per epoch, in tokens
  private s = new Map<string, TenantState>();
  private borrowCap = new Map<string, number>();
  private admittedTotal = 0;

  constructor(private cfg: AdaptiveConfig) {
    const e = cfg.epochMs ?? 100;
    this.clock = new EpochClock(e);
    this.alpha = cfg.alpha ?? 0.5;
    this.headroom = cfg.headroom ?? 1.2;
    this.reserve = cfg.reserveFraction ?? 0.25;
    this.perEpoch = cfg.capacityPerSec * (e / 1000);
    let sum = 0;
    for (const [id, rate] of Object.entries(cfg.guarantees)) {
      this.g.set(id, rate * (e / 1000));
      sum += rate;
    }
    if (sum > cfg.capacityPerSec + 1e-9) throw new Error('sum of guarantees exceeds capacity');
    for (const id of this.g.keys()) this.ensure(id);
    this.computeBorrowCaps();
  }

  private ensure(id: string): TenantState {
    let t = this.s.get(id);
    if (!t) {
      // Until we have seen it, assume a tenant wants exactly its guarantee.
      const guess = this.g.get(id) ?? 0;
      t = { used: 0, borrowed: 0, arrivals: 0, ewma: guess, est: guess, credit: guess };
      this.s.set(id, t);
    }
    return t;
  }

  private roll(epochs: number) {
    for (let k = 0; k < Math.min(epochs, 50); k++) {
      for (const [id, t] of this.s) {
        t.ewma = this.alpha * t.arrivals + (1 - this.alpha) * t.ewma;
        t.est = Math.max(t.arrivals, t.ewma); // up instantly, down smoothly
        // Guarantee credit: fractional tokens per epoch carry over (at most one extra token),
        // so a guarantee of 2.5 tokens per epoch delivers 2.5 on average, not 2.
        const G = this.g.get(id) ?? 0;
        t.credit = Math.min(t.credit + G, G + 1);
        t.used = 0; t.borrowed = 0; t.arrivals = 0;
      }
    }
    this.admittedTotal = 0;
    this.computeBorrowCaps();
  }

  /** Split the predicted-spare capacity among tenants that want more than their guarantee. */
  private computeBorrowCaps() {
    const ids = [...this.s.keys()];
    const G = (id: string) => this.g.get(id) ?? 0;
    const want = ids.map((id) => this.s.get(id)!.est * this.headroom);
    const base = ids.map((id, i) => Math.min(want[i], G(id)));
    const spare = Math.max(0, this.perEpoch - base.reduce((a, b) => a + b, 0));
    const excess = ids.map((id, i) => Math.max(0, want[i] - G(id)));
    const weights = ids.map((id) => Math.max(G(id), 1e-6));
    const caps = waterFill(spare, excess, weights);
    this.borrowCap.clear();
    ids.forEach((id, i) => this.borrowCap.set(id, caps[i]));
  }

  /** Tokens that other tenants may still claim as their guarantee this epoch. */
  private protectedFor(exclude: string): number {
    let p = 0;
    for (const [id, t] of this.s) {
      if (id === exclude) continue;
      const G = this.g.get(id) ?? 0;
      const prot = Math.min(G, Math.max(t.est, this.reserve * G));
      p += Math.max(0, prot - t.used);
    }
    return p;
  }

  async admit(req: AdmitRequest): Promise<AdmitResult> {
    const now = req.now ?? Date.now();
    const cost = req.cost ?? 1;
    const crossed = this.clock.advance(now);
    if (crossed > 0) this.roll(crossed);

    const fresh = !this.s.has(req.tenantId);
    const t = this.ensure(req.tenantId);
    if (fresh) this.computeBorrowCaps();
    t.arrivals += cost;

    if (t.credit + 1e-9 >= cost) {
      t.credit -= cost; t.used += cost; this.admittedTotal += cost;
      return { allowed: true, retryAfterMs: 0, reason: 'ok' };
    }
    const cap = this.borrowCap.get(req.tenantId) ?? 0;
    const fits = this.admittedTotal + this.protectedFor(req.tenantId) + cost <= this.perEpoch + 1e-9;
    if (fits && t.borrowed + cost <= cap + 1e-9) {
      t.used += cost; t.borrowed += cost; this.admittedTotal += cost;
      return { allowed: true, retryAfterMs: 0, reason: 'ok' };
    }
    return { allowed: false, retryAfterMs: this.clock.epochMs, reason: 'rate-limited' };
  }
}
