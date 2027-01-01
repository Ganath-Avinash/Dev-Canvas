import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { Redis } from 'ioredis';
import {
  RedisAdaptiveLimiter, RedisMaxMinFairLimiter, RedisSlidingWindowLimiter, ClassAwareLimiter,
  TokenBucketLimiter, admittedBetween, generateArrivals, jainIndex, runSim, type Limiter, type AdmitRequest,
} from './index';

const url = process.env.REDIS_URL;

/** Routes calls round-robin across several limiter instances, like a load balancer in front of gateways. */
class RoundRobin implements Limiter {
  name = 'round-robin'; private i = 0;
  constructor(private ls: Limiter[]) {}
  admit(r: AdmitRequest) { return this.ls[this.i++ % this.ls.length].admit(r); }
}

describe.skipIf(!url)('Redis-backed limiters (shared across two gateways)', () => {
  const redis = new Redis(url ?? 'redis://localhost:6379');
  beforeEach(async () => { await redis.flushdb(); });
  afterAll(async () => { await redis.quit(); });

  const cfg = { capacityPerSec: 100, guarantees: { a: 25, b: 25, c: 25, d: 25 }, epochMs: 100 };
  const two = () => new RoundRobin([new RedisAdaptiveLimiter(redis, cfg), new RedisAdaptiveLimiter(redis, cfg)]);

  it('sliding window: one global budget across instances', async () => {
    const mk = () => new RedisSlidingWindowLimiter(redis, { windowMs: 1000, limit: 3 });
    const l = new RoundRobin([mk(), mk()]);
    const out: boolean[] = [];
    for (const t of [0, 100, 200, 300]) out.push((await l.admit({ tenantId: 'a', class: 'doc-op', now: t })).allowed);
    expect(out).toEqual([true, true, true, false]);
    const r = await l.admit({ tenantId: 'a', class: 'doc-op', now: 400 });
    expect(r.retryAfterMs).toBe(600);
    expect((await l.admit({ tenantId: 'a', class: 'doc-op', now: 1001 })).allowed).toBe(true);
  });

  it('max-min: splits capacity between two saturating tenants', async () => {
    const mk = () => new RedisMaxMinFairLimiter(redis, { capacityPerSec: 100, epochMs: 100 });
    const arr = generateArrivals([
      { tenantId: 'a', fromMs: 0, toMs: 3000, ratePerSec: 400 },
      { tenantId: 'b', fromMs: 0, toMs: 3000, ratePerSec: 400 },
    ], 1);
    const r = await runSim(new RoundRobin([mk(), mk()]), arr);
    expect(r.totalAdmitted / 3).toBeLessThanOrEqual(110);
    expect(jainIndex([r.admitted.get('a')!, r.admitted.get('b')!])).toBeGreaterThan(0.97);
  });

  it('adaptive: guarantee holds next to a flood, across instances', async () => {
    const arr = [
      ...Array.from({ length: 100 }, (_, i) => ({ t: i * 50 + 3, tenantId: 'b' })),
      ...generateArrivals([{ tenantId: 'c', fromMs: 0, toMs: 5000, ratePerSec: 1000 }], 3),
    ].sort((x, y) => x.t - y.t);
    const r = await runSim(two(), arr);
    expect(r.admitted.get('b')).toBe(100);
  });

  it('adaptive: total stays within capacity and a lone tenant borrows', async () => {
    const arr = generateArrivals(['a', 'b', 'c', 'd'].map((t, i) => ({ tenantId: t, fromMs: 0, toMs: 5000, ratePerSec: 80 + i * 150 })), 13);
    const r = await runSim(two(), arr);
    expect(r.totalAdmitted).toBeLessThanOrEqual(100 * 5 + 10);
    await redis.flushdb();
    const lone = await runSim(two(), generateArrivals([{ tenantId: 'a', fromMs: 0, toMs: 5000, ratePerSec: 300 }], 5));
    expect(lone.admitted.get('a')! / 5).toBeGreaterThan(60);
  });

  it('adaptive: reclamation within two epochs', async () => {
    const arr = [
      ...generateArrivals([{ tenantId: 'a', fromMs: 0, toMs: 5000, ratePerSec: 1000 }], 9),
      ...Array.from({ length: 50 }, (_, i) => ({ t: 3000 + i * 40 + 1, tenantId: 'b' })),
    ].sort((x, y) => x.t - y.t);
    const r = await runSim(two(), arr);
    expect(admittedBetween(r, 'b', 3200, 5000)).toBe(arr.filter((x) => x.tenantId === 'b' && x.t >= 3200).length);
  });

  it('adaptive: tenants not in the config get the default guarantee', async () => {
    const mk = () => new RedisAdaptiveLimiter(redis, { capacityPerSec: 100, guarantees: {}, defaultGuaranteePerSec: 20, epochMs: 100 });
    const arr = [
      ...Array.from({ length: 100 }, (_, i) => ({ t: i * 100 + 5, tenantId: 'newbie' })), // 10/s, under 20/s
      ...generateArrivals([{ tenantId: 'hog', fromMs: 0, toMs: 10000, ratePerSec: 1000 }], 4),
    ].sort((x, y) => x.t - y.t);
    const r = await runSim(new RoundRobin([mk(), mk()]), arr);
    expect(r.admitted.get('newbie')).toBe(100);
  });
});

describe('ClassAwareLimiter', () => {
  it('presence never consumes the document budget', async () => {
    const main = new TokenBucketLimiter({ capacity: 2, refillPerSec: 0.001 });
    const l = new ClassAwareLimiter(main, new TokenBucketLimiter({ capacity: 1, refillPerSec: 0.001 }));
    const pres = await Promise.all(Array.from({ length: 5 }, () => l.admit({ tenantId: 't', class: 'presence', now: 0 })));
    expect(pres.filter((x) => x.allowed).length).toBe(1);
    const docs = await Promise.all(Array.from({ length: 3 }, () => l.admit({ tenantId: 't', class: 'doc-op', now: 0 })));
    expect(docs.map((x) => x.allowed)).toEqual([true, true, false]);
  });
});
