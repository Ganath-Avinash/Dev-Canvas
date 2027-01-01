import { Redis } from 'ioredis';
import type { AdmitRequest, AdmitResult, Limiter } from './types';
import type { TokenBucketConfig } from './tokenBucket';

/**
 * Atomic token bucket in Redis. One round trip per decision, shared across
 * all gateway instances so a tenant's budget is global, not per instance.
 * KEYS[1] bucket key; ARGV: capacity, refillPerSec, nowMs, cost
 * Returns {allowed, retryAfterMs}.
 */
export const TOKEN_BUCKET_LUA = `
local cap = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local cost = tonumber(ARGV[4])
local h = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(h[1])
local ts = tonumber(h[2])
if tokens == nil then tokens = cap; ts = now end
local elapsed = math.max(0, now - ts) / 1000
tokens = math.min(cap, tokens + elapsed * rate)
local allowed = 0
local retry = 0
if tokens >= cost then
  tokens = tokens - cost
  allowed = 1
else
  retry = math.ceil((cost - tokens) / rate * 1000)
end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'ts', now)
redis.call('PEXPIRE', KEYS[1], math.ceil(cap / rate * 1000) * 2 + 1000)
return {allowed, retry}
`;

export class RedisTokenBucketLimiter implements Limiter {
  readonly name = 'redis-token-bucket';
  constructor(private redis: Redis, private cfg: TokenBucketConfig, private prefix = 'dc:rl') {}

  async admit(req: AdmitRequest): Promise<AdmitResult> {
    const now = req.now ?? Date.now();
    const res = (await this.redis.eval(
      TOKEN_BUCKET_LUA, 1, `${this.prefix}:${req.tenantId}`,
      this.cfg.capacity, this.cfg.refillPerSec, now, req.cost ?? 1,
    )) as [number, number];
    return res[0] === 1
      ? { allowed: true, retryAfterMs: 0, reason: 'ok' }
      : { allowed: false, retryAfterMs: res[1], reason: 'rate-limited' };
  }
}
