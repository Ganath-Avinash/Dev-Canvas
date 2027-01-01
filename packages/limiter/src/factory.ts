import type { Redis } from 'ioredis';
import type { Limiter } from './types';
import { TokenBucketLimiter } from './tokenBucket';
import { RedisTokenBucketLimiter } from './redisTokenBucket';
import { SlidingWindowLimiter } from './slidingWindow';
import { RedisSlidingWindowLimiter } from './redisSlidingWindow';
import { MaxMinFairLimiter } from './maxMinFair';
import { AdaptiveLimiter } from './adaptive';
import { RedisAdaptiveLimiter, RedisMaxMinFairLimiter } from './redisEpoch';
import { ClassAwareLimiter } from './classAware';
import type { AdaptiveConfig } from './adaptivePlanner';

export type LimiterKind = 'token-bucket' | 'sliding-window' | 'max-min' | 'adaptive';

export interface LimiterOptions {
  kind: LimiterKind;
  /** Shared state: pass a Redis client to make decisions global across gateways. */
  redis?: Redis;
  /** Total capacity for max-min and adaptive, tokens per second. */
  capacityPerSec: number;
  /** Per-tenant rate for token bucket and sliding window, tokens per second. */
  perTenantRatePerSec: number;
  /** Token bucket burst size. Defaults to 2x the rate. */
  burst?: number;
  guarantees?: Record<string, number>;
  defaultGuaranteePerSec?: number;
  epochMs?: number;
  /** Presence budget per tenant. Set presenceRatePerSec > 0 to enable class-aware admission. */
  presenceRatePerSec?: number;
  presenceBurst?: number;
}

export function createLimiter(o: LimiterOptions): Limiter {
  const r = o.redis;
  let main: Limiter;
  switch (o.kind) {
    case 'token-bucket': {
      const cfg = { capacity: o.burst ?? o.perTenantRatePerSec * 2, refillPerSec: o.perTenantRatePerSec };
      main = r ? new RedisTokenBucketLimiter(r, cfg) : new TokenBucketLimiter(cfg);
      break;
    }
    case 'sliding-window': {
      const cfg = { windowMs: 1000, limit: o.perTenantRatePerSec };
      main = r ? new RedisSlidingWindowLimiter(r, cfg) : new SlidingWindowLimiter(cfg);
      break;
    }
    case 'max-min': {
      const cfg = { capacityPerSec: o.capacityPerSec, epochMs: o.epochMs };
      main = r ? new RedisMaxMinFairLimiter(r, cfg) : new MaxMinFairLimiter(cfg);
      break;
    }
    case 'adaptive': {
      const cfg: AdaptiveConfig = {
        capacityPerSec: o.capacityPerSec, guarantees: o.guarantees ?? {},
        defaultGuaranteePerSec: o.defaultGuaranteePerSec, epochMs: o.epochMs,
      };
      main = r ? new RedisAdaptiveLimiter(r, cfg) : new AdaptiveLimiter(cfg);
      break;
    }
  }
  if (!o.presenceRatePerSec) return main;
  const pcfg = { capacity: o.presenceBurst ?? o.presenceRatePerSec * 2, refillPerSec: o.presenceRatePerSec };
  return new ClassAwareLimiter(main, r ? new RedisTokenBucketLimiter(r, pcfg, 'dc:presence') : new TokenBucketLimiter(pcfg));
}
