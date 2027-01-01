import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Redis } from 'ioredis';
import { RedisTokenBucketLimiter } from './redisTokenBucket';

// Runs only when REDIS_URL is set (CI and docker compose provide it).
const url = process.env.REDIS_URL;
describe.skipIf(!url)('RedisTokenBucketLimiter', () => {
  let redis: Redis;
  beforeAll(async () => { redis = new Redis(url!); await redis.flushdb(); });
  afterAll(async () => { await redis.quit(); });

  it('matches in-memory semantics and shares state across limiter instances', async () => {
    const a = new RedisTokenBucketLimiter(redis, { capacity: 3, refillPerSec: 1 });
    const b = new RedisTokenBucketLimiter(redis, { capacity: 3, refillPerSec: 1 }); // "another gateway"
    const out: boolean[] = [];
    for (const l of [a, b, a, b]) out.push((await l.admit({ tenantId: 't', class: 'doc-op', now: 1000 })).allowed);
    expect(out).toEqual([true, true, true, false]);
    expect((await a.admit({ tenantId: 't', class: 'doc-op', now: 2000 })).allowed).toBe(true);
  });
});
