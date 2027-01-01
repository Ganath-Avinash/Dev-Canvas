import { Redis } from 'ioredis';
import type { AdmitRequest, AdmitResult, Limiter } from './types';
import type { SlidingWindowConfig } from './slidingWindow';

/** KEYS[1] zset; ARGV: nowMs, windowMs, limit, cost, uniqueId. Returns {allowed, retryAfterMs}. */
export const SLIDING_WINDOW_LUA = `
local now = tonumber(ARGV[1]); local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3]); local cost = tonumber(ARGV[4])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
local n = redis.call('ZCARD', KEYS[1])
if n + cost <= limit then
  for i = 1, cost do redis.call('ZADD', KEYS[1], now, ARGV[5] .. ':' .. i) end
  redis.call('PEXPIRE', KEYS[1], window * 2)
  return {1, 0}
end
local idx = n + cost - limit - 1
local e = redis.call('ZRANGE', KEYS[1], idx, idx, 'WITHSCORES')
local retry = 1
if e[2] then retry = math.max(1, tonumber(e[2]) + window - now) end
return {0, retry}
`;

/** Sliding-window log shared across gateways. Costs must be whole numbers. */
export class RedisSlidingWindowLimiter implements Limiter {
  readonly name = 'redis-sliding-window';
  private seq = 0;
  private uid = Math.random().toString(36).slice(2, 8);
  constructor(private redis: Redis, private cfg: SlidingWindowConfig, private prefix = 'dc:sw') {}

  async admit(req: AdmitRequest): Promise<AdmitResult> {
    const limit = this.cfg.perTenantLimit?.[req.tenantId] ?? this.cfg.limit;
    const res = (await this.redis.eval(
      SLIDING_WINDOW_LUA, 1, `${this.prefix}:${req.tenantId}`,
      req.now ?? Date.now(), this.cfg.windowMs, limit, Math.max(1, Math.round(req.cost ?? 1)), `${this.uid}${this.seq++}`,
    )) as [number, number];
    return res[0] === 1
      ? { allowed: true, retryAfterMs: 0, reason: 'ok' }
      : { allowed: false, retryAfterMs: res[1], reason: 'rate-limited' };
  }
}
