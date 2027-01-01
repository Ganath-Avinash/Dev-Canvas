import { waterFill } from './fairness';

export interface AdaptiveConfig {
  /** Total capacity across all tenants, tokens per second. */
  capacityPerSec: number;
  /** Guaranteed rate per listed tenant, tokens per second. Their sum must not exceed capacity. */
  guarantees: Record<string, number>;
  /**
   * Guaranteed rate for tenants not listed above (for example tenants created at run time).
   * Defaults to 0: such tenants can only borrow. If the sum of all guarantees in use exceeds
   * capacity, the guarantee becomes best-effort, so size this with the tenant count in mind.
   */
  defaultGuaranteePerSec?: number;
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

interface Est { ewma: number; est: number }

/**
 * The demand model shared by the in-memory and Redis adaptive limiters:
 * guarantees, demand estimates, borrow caps and protected reserves.
 * It sees only per-epoch arrival totals, never individual messages.
 */
export class AdaptivePlanner {
  readonly epochMs: number;
  readonly perEpoch: number;
  private alpha: number;
  private headroom: number;
  private reserve: number;
  private guar = new Map<string, number>(); // tokens per epoch
  private defaultG: number;
  private est = new Map<string, Est>();
  private caps = new Map<string, number>();
  private dirty = true;

  constructor(cfg: AdaptiveConfig) {
    this.epochMs = cfg.epochMs ?? 100;
    this.alpha = cfg.alpha ?? 0.5;
    this.headroom = cfg.headroom ?? 1.2;
    this.reserve = cfg.reserveFraction ?? 0.25;
    this.perEpoch = cfg.capacityPerSec * (this.epochMs / 1000);
    this.defaultG = (cfg.defaultGuaranteePerSec ?? 0) * (this.epochMs / 1000);
    let sum = 0;
    for (const [id, rate] of Object.entries(cfg.guarantees)) {
      this.guar.set(id, rate * (this.epochMs / 1000));
      sum += rate;
    }
    if (sum > cfg.capacityPerSec + 1e-9) throw new Error('sum of guarantees exceeds capacity');
    for (const id of this.guar.keys()) this.ensure(id);
  }

  /** Guarantee in tokens per epoch. */
  g(id: string): number { return this.guar.get(id) ?? this.defaultG; }

  ensure(id: string): boolean {
    if (this.est.has(id)) return false;
    // Until we have seen it, assume a tenant wants exactly its guarantee.
    this.est.set(id, { ewma: this.g(id), est: this.g(id) });
    this.dirty = true;
    return true;
  }

  ids(): string[] { return [...this.est.keys()]; }

  /** Close an epoch. Tenants missing from `arrivals` had zero demand. */
  endEpoch(arrivals: Map<string, number>) {
    for (const id of arrivals.keys()) this.ensure(id);
    for (const [id, e] of this.est) {
      const a = arrivals.get(id) ?? 0;
      e.ewma = this.alpha * a + (1 - this.alpha) * e.ewma;
      e.est = Math.max(a, e.ewma); // up instantly, down smoothly
    }
    this.dirty = true;
  }

  /** Max tokens this tenant may borrow per epoch: weighted max-min share of the predicted spare capacity. */
  borrowCap(id: string): number {
    if (this.dirty) this.recompute();
    return this.caps.get(id) ?? 0;
  }

  /** Part of the tenant's guarantee that borrowers must leave untouched this epoch. */
  protect(id: string): number {
    const G = this.g(id);
    const e = this.est.get(id);
    return Math.min(G, Math.max(e?.est ?? G, this.reserve * G));
  }

  private recompute() {
    const ids = this.ids();
    const want = ids.map((id) => this.est.get(id)!.est * this.headroom);
    const base = ids.map((id, i) => Math.min(want[i], this.g(id)));
    const spare = Math.max(0, this.perEpoch - base.reduce((a, b) => a + b, 0));
    const excess = ids.map((id, i) => Math.max(0, want[i] - this.g(id)));
    const weights = ids.map((id) => Math.max(this.g(id), 1e-6));
    const alloc = waterFill(spare, excess, weights);
    this.caps.clear();
    ids.forEach((id, i) => this.caps.set(id, alloc[i]));
    this.dirty = false;
  }
}
