import { describe, it, expect } from 'vitest';
import {
  AdaptiveLimiter, MaxMinFairLimiter, SlidingWindowLimiter, TokenBucketLimiter,
  admittedBetween, generateArrivals, jainIndex, runSim, waterFill, mulberry32,
} from './index';

const op = (tenantId: string, now: number) => ({ tenantId, class: 'doc-op' as const, now });

describe('fairness helpers', () => {
  it('jain index', () => {
    expect(jainIndex([5, 5, 5, 5])).toBeCloseTo(1);
    expect(jainIndex([10, 0, 0, 0])).toBeCloseTo(0.25);
  });
  it('waterFill is max-min fair and never exceeds demand or total', () => {
    expect(waterFill(10, [2, 8, 8])).toEqual([2, 4, 4]);
    expect(waterFill(10, [1, 1])).toEqual([1, 1]);
    const w = waterFill(12, [100, 100], [1, 3]);
    expect(w[0]).toBeCloseTo(3); expect(w[1]).toBeCloseTo(9);
  });
  it('waterFill property: random inputs', () => {
    const r = mulberry32(7);
    for (let k = 0; k < 200; k++) {
      const n = 1 + Math.floor(r() * 6);
      const d = Array.from({ length: n }, () => r() * 20);
      const total = r() * 50;
      const a = waterFill(total, d);
      a.forEach((x, i) => expect(x).toBeLessThanOrEqual(d[i] + 1e-9));
      expect(a.reduce((s, x) => s + x, 0)).toBeLessThanOrEqual(total + 1e-9);
    }
  });
});

describe('SlidingWindowLimiter', () => {
  it('enforces the limit inside the window and frees budget as it slides', async () => {
    const l = new SlidingWindowLimiter({ windowMs: 1000, limit: 3 });
    const out = [];
    for (const t of [0, 100, 200, 300]) out.push((await l.admit(op('a', t))).allowed);
    expect(out).toEqual([true, true, true, false]);
    const r = await l.admit(op('a', 400));
    expect(r.allowed).toBe(false);
    expect(r.retryAfterMs).toBe(600);
    expect((await l.admit(op('a', 1001))).allowed).toBe(true);
  });
  it('isolates tenants', async () => {
    const l = new SlidingWindowLimiter({ windowMs: 1000, limit: 1 });
    await l.admit(op('a', 0));
    expect((await l.admit(op('b', 0))).allowed).toBe(true);
  });
});

describe('MaxMinFairLimiter', () => {
  it('splits capacity equally between two saturating tenants', async () => {
    const l = new MaxMinFairLimiter({ capacityPerSec: 100, epochMs: 100 });
    const arr = generateArrivals([
      { tenantId: 'a', fromMs: 0, toMs: 5000, ratePerSec: 400 },
      { tenantId: 'b', fromMs: 0, toMs: 5000, ratePerSec: 400 },
    ], 1);
    const r = await runSim(l, arr);
    expect(r.totalAdmitted / 5).toBeLessThanOrEqual(110);
    expect(jainIndex([r.admitted.get('a')!, r.admitted.get('b')!])).toBeGreaterThan(0.98);
  });
  it('has no guarantee: a tenant returning after idling is starved for an epoch', async () => {
    const l = new MaxMinFairLimiter({ capacityPerSec: 100, epochMs: 100 });
    const arr = generateArrivals([
      { tenantId: 'noisy', fromMs: 0, toMs: 3000, ratePerSec: 500 },
      { tenantId: 'quiet', fromMs: 0, toMs: 500, ratePerSec: 40 },
      { tenantId: 'quiet', fromMs: 2000, toMs: 3000, ratePerSec: 40 },
    ], 2);
    const r = await runSim(l, arr);
    // 'quiet' was known but idle for 1.5 s. In its first 100 ms back, max-min saw zero demand and allots nothing.
    expect(admittedBetween(r, 'quiet', 2000, 2100)).toBe(0);
  });
});

describe('AdaptiveLimiter', () => {
  const cfg = { capacityPerSec: 100, guarantees: { a: 25, b: 25, c: 25, d: 25 }, epochMs: 100 };

  it('rejects guarantees that oversubscribe capacity', () => {
    expect(() => new AdaptiveLimiter({ capacityPerSec: 10, guarantees: { a: 6, b: 6 } })).toThrow();
  });

  it('guarantee: a tenant within its rate is never rejected, even next to a flood', async () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const l = new AdaptiveLimiter(cfg);
      // b sends at 20/s (under its 25/s guarantee) as a regular stream, c floods at 1000/s.
      const arr = [
        ...Array.from({ length: 200 }, (_, i) => ({ t: i * 50 + 3, tenantId: 'b' })),
        ...generateArrivals([{ tenantId: 'c', fromMs: 0, toMs: 10000, ratePerSec: 1000 }], seed),
      ].sort((x, y) => x.t - y.t);
      const r = await runSim(l, arr);
      expect(r.admitted.get('b')).toBe(200); // zero guarantee violations
    }
  });

  it('never admits more than capacity (plus one epoch of slack)', async () => {
    for (const seed of [11, 12, 13]) {
      const l = new AdaptiveLimiter(cfg);
      const arr = generateArrivals(['a', 'b', 'c', 'd'].map((t, i) => ({ tenantId: t, fromMs: 0, toMs: 10000, ratePerSec: 80 + i * 150 })), seed);
      const r = await runSim(l, arr);
      expect(r.totalAdmitted).toBeLessThanOrEqual(100 * 10 + 10);
    }
  });

  it('borrows idle capacity: a lone active tenant exceeds its own guarantee', async () => {
    const l = new AdaptiveLimiter(cfg);
    const arr = generateArrivals([{ tenantId: 'a', fromMs: 0, toMs: 10000, ratePerSec: 300 }], 5);
    const r = await runSim(l, arr);
    const perSec = r.admitted.get('a')! / 10;
    expect(perSec).toBeGreaterThan(60); // token bucket at 25/s would give 25
    expect(perSec).toBeLessThanOrEqual(101);
  });

  it('beats a fixed token bucket on utilisation when only one tenant is busy', async () => {
    const arr = generateArrivals([{ tenantId: 'a', fromMs: 0, toMs: 10000, ratePerSec: 300 }], 6);
    const fixed = await runSim(new TokenBucketLimiter({ capacity: 25, refillPerSec: 25 }), arr);
    const adaptive = await runSim(new AdaptiveLimiter(cfg), arr);
    expect(adaptive.totalAdmitted).toBeGreaterThan(fixed.totalAdmitted * 2);
  });

  it('reclamation: a returning tenant is whole again within two epochs', async () => {
    const l = new AdaptiveLimiter(cfg);
    // a hogs the pool for 3 s; b is idle, then returns at exactly its guarantee (25/s) at t=3000.
    const arr = [
      ...generateArrivals([{ tenantId: 'a', fromMs: 0, toMs: 5000, ratePerSec: 1000 }], 9),
      ...Array.from({ length: 50 }, (_, i) => ({ t: 3000 + i * 40 + 1, tenantId: 'b' })),
    ].sort((x, y) => x.t - y.t);
    const r = await runSim(l, arr);
    const epoch = 100;
    // Epoch 1 after return gets at least the protected reserve (25% of 2.5 tokens per epoch, so >= 0 to 1).
    // From the third epoch on, every message is admitted.
    expect(admittedBetween(r, 'b', 3000 + 2 * epoch, 5000)).toBe(
      arr.filter((x) => x.tenantId === 'b' && x.t >= 3000 + 2 * epoch).length,
    );
  });

  it('fair among borrowers: two hogs with equal guarantees split spare capacity evenly', async () => {
    const l = new AdaptiveLimiter(cfg);
    const arr = generateArrivals([
      { tenantId: 'a', fromMs: 0, toMs: 10000, ratePerSec: 500 },
      { tenantId: 'b', fromMs: 0, toMs: 10000, ratePerSec: 500 },
    ], 21);
    const r = await runSim(l, arr);
    expect(jainIndex([r.admitted.get('a')!, r.admitted.get('b')!])).toBeGreaterThan(0.98);
  });
});
