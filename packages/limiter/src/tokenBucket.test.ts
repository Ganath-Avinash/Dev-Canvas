import { describe, it, expect } from 'vitest';
import { TokenBucketLimiter } from './tokenBucket';

const base = { tenantId: 't1', class: 'doc-op' as const };

describe('TokenBucketLimiter', () => {
  it('allows a burst up to capacity then rejects', async () => {
    const l = new TokenBucketLimiter({ capacity: 3, refillPerSec: 1 });
    const r = [];
    for (let i = 0; i < 4; i++) r.push((await l.admit({ ...base, now: 0 })).allowed);
    expect(r).toEqual([true, true, true, false]);
  });

  it('refills over time and never exceeds capacity', async () => {
    const l = new TokenBucketLimiter({ capacity: 2, refillPerSec: 2 });
    await l.admit({ ...base, now: 0 });
    await l.admit({ ...base, now: 0 });
    expect((await l.admit({ ...base, now: 0 })).allowed).toBe(false);
    expect((await l.admit({ ...base, now: 500 })).allowed).toBe(true);
    // long idle: still capped at 2
    const ok = [];
    for (let i = 0; i < 3; i++) ok.push((await l.admit({ ...base, now: 100000 })).allowed);
    expect(ok).toEqual([true, true, false]);
  });

  it('isolates tenants', async () => {
    const l = new TokenBucketLimiter({ capacity: 1, refillPerSec: 1 });
    expect((await l.admit({ tenantId: 'a', class: 'doc-op', now: 0 })).allowed).toBe(true);
    expect((await l.admit({ tenantId: 'a', class: 'doc-op', now: 0 })).allowed).toBe(false);
    expect((await l.admit({ tenantId: 'b', class: 'doc-op', now: 0 })).allowed).toBe(true);
  });

  it('reports a sensible retryAfterMs', async () => {
    const l = new TokenBucketLimiter({ capacity: 1, refillPerSec: 2 });
    await l.admit({ ...base, now: 0 });
    const r = await l.admit({ ...base, now: 0 });
    expect(r.retryAfterMs).toBe(500);
  });
});
