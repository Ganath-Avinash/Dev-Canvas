import type { Limiter } from './types';
import { jainIndex } from './fairness';

/** Small deterministic PRNG so experiments are reproducible from a seed. */
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Phase { tenantId: string; fromMs: number; toMs: number; ratePerSec: number }
export interface Arrival { t: number; tenantId: string }

/** Poisson arrivals for each phase, merged and sorted by time. */
export function generateArrivals(phases: Phase[], seed: number): Arrival[] {
  const rnd = mulberry32(seed);
  const out: Arrival[] = [];
  for (const p of phases) {
    if (p.ratePerSec <= 0) continue;
    let t = p.fromMs;
    for (;;) {
      t += (-Math.log(1 - rnd()) / p.ratePerSec) * 1000;
      if (t >= p.toMs) break;
      out.push({ t, tenantId: p.tenantId });
    }
  }
  return out.sort((x, y) => x.t - y.t);
}

export interface SimResult {
  arrived: Map<string, number>;
  admitted: Map<string, number>;
  admittedAt: { t: number; tenantId: string }[];
  totalAdmitted: number;
}

export async function runSim(limiter: Limiter, arrivals: Arrival[]): Promise<SimResult> {
  const arrived = new Map<string, number>(), admitted = new Map<string, number>();
  const admittedAt: SimResult['admittedAt'] = [];
  for (const a of arrivals) {
    arrived.set(a.tenantId, (arrived.get(a.tenantId) ?? 0) + 1);
    const r = await limiter.admit({ tenantId: a.tenantId, class: 'doc-op', now: a.t });
    if (r.allowed) {
      admitted.set(a.tenantId, (admitted.get(a.tenantId) ?? 0) + 1);
      admittedAt.push({ t: a.t, tenantId: a.tenantId });
    }
  }
  return { arrived, admitted, admittedAt, totalAdmitted: admittedAt.length };
}

/** Jain index over admitted/min(demand, fairTarget) style ratios is left to the harness; this is plain admitted counts. */
export const jainOfAdmitted = (r: SimResult, tenants: string[]) => jainIndex(tenants.map((t) => r.admitted.get(t) ?? 0));

/** Admitted count for one tenant inside [fromMs, toMs). */
export function admittedBetween(r: SimResult, tenantId: string, fromMs: number, toMs: number) {
  return r.admittedAt.filter((x) => x.tenantId === tenantId && x.t >= fromMs && x.t < toMs).length;
}
