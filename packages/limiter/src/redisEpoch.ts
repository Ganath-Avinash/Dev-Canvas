import { Redis } from 'ioredis';
import type { AdmitRequest, AdmitResult, Limiter } from './types';
import { waterFill } from './fairness';
import { AdaptivePlanner, type AdaptiveConfig } from './adaptivePlanner';

const ttl = (epochMs: number) => Math.max(5000, epochMs * 60);

async function readArrivals(redis: Redis, key: string): Promise<Map<string, number>> {
  const h = await redis.hgetall(key);
  return new Map(Object.entries(h).map(([k, v]) => [k, Number(v)]));
}

/** KEYS: arrivals, used. ARGV: tenant, cost, allowance, ttlMs. */
const MAXMIN_LUA = `
redis.call('HINCRBYFLOAT', KEYS[1], ARGV[1], ARGV[2])
local used = tonumber(redis.call('HGET', KEYS[2], ARGV[1]) or '0')
local cost = tonumber(ARGV[2])
local ok = 0
if used + cost <= tonumber(ARGV[3]) + 1e-9 then
  redis.call('HINCRBYFLOAT', KEYS[2], ARGV[1], cost); ok = 1
end
redis.call('PEXPIRE', KEYS[1], ARGV[4]); redis.call('PEXPIRE', KEYS[2], ARGV[4])
return ok
`;

/**
 * Max-min fair baseline with epoch counters shared in Redis. Epochs are wall-clock
 * aligned (floor(now / epochMs)) so every gateway agrees on the boundaries. Each gateway
 * derives the same allocation from the previous epoch's shared arrival counts.
 */
export class RedisMaxMinFairLimiter implements Limiter {
  readonly name = 'redis-max-min-fair';
  private perEpoch: number;
  private known = new Set<string>();
  private alloc = new Map<string, number>();
  private epoch: number | null = null;

  constructor(private redis: Redis, private cfg: { capacityPerSec: number; epochMs?: number }, private prefix = 'dc:mm') {
    this.perEpoch = cfg.capacityPerSec * ((cfg.epochMs ?? 100) / 1000);
  }
  private get epochMs() { return this.cfg.epochMs ?? 100; }

  async admit(req: AdmitRequest): Promise<AdmitResult> {
    const now = req.now ?? Date.now();
    const cost = req.cost ?? 1;
    const e = Math.floor(now / this.epochMs);
    if (this.epoch !== e) {
      const prev = await readArrivals(this.redis, `${this.prefix}:${e - 1}:a`);
      for (const id of prev.keys()) this.known.add(id);
      const ids = [...this.known];
      const a = waterFill(this.perEpoch, ids.map((id) => prev.get(id) ?? 0));
      this.alloc = new Map(ids.map((id, i) => [id, a[i]]));
      this.epoch = e;
    }
    this.known.add(req.tenantId);
    const allowance = this.alloc.get(req.tenantId) ?? this.perEpoch / this.known.size;
    const ok = await this.redis.eval(
      MAXMIN_LUA, 2, `${this.prefix}:${e}:a`, `${this.prefix}:${e}:u`,
      req.tenantId, cost, allowance, ttl(this.epochMs),
    );
    return ok === 1
      ? { allowed: true, retryAfterMs: 0, reason: 'ok' }
      : { allowed: false, retryAfterMs: this.epochMs - (now % this.epochMs), reason: 'rate-limited' };
  }
}

/**
 * KEYS: arrivals, used (incl. '__T' total), borrowed, credit.
 * ARGV: tenant, cost, G, borrowCap, perEpoch, epoch, ttlMs, n, then n pairs (tenantId, protectedTokens).
 */
const ADAPTIVE_LUA = `
local tenant = ARGV[1]; local cost = tonumber(ARGV[2]); local G = tonumber(ARGV[3])
local cap = tonumber(ARGV[4]); local per = tonumber(ARGV[5]); local e = tonumber(ARGV[6])
local ttl = tonumber(ARGV[7]); local n = tonumber(ARGV[8])
redis.call('HINCRBYFLOAT', KEYS[1], tenant, cost)
local c = tonumber(redis.call('HGET', KEYS[4], 'c:' .. tenant))
local le = tonumber(redis.call('HGET', KEYS[4], 'e:' .. tenant))
if c == nil then c = G; le = e end
if e > le then c = math.min(c + (e - le) * G, G + 1); le = e end
local total = tonumber(redis.call('HGET', KEYS[2], '__T') or '0')
local ok = 0
if c + 1e-9 >= cost then
  c = c - cost; ok = 1
else
  local prot = 0
  for i = 0, n - 1 do
    local id = ARGV[9 + 2 * i]
    if id ~= tenant then
      local u = tonumber(redis.call('HGET', KEYS[2], id) or '0')
      local p = tonumber(ARGV[10 + 2 * i])
      if p > u then prot = prot + (p - u) end
    end
  end
  local b = tonumber(redis.call('HGET', KEYS[3], tenant) or '0')
  if total + prot + cost <= per + 1e-9 and b + cost <= cap + 1e-9 then
    ok = 1
    redis.call('HINCRBYFLOAT', KEYS[3], tenant, cost)
  end
end
if ok == 1 then
  redis.call('HINCRBYFLOAT', KEYS[2], tenant, cost)
  redis.call('HINCRBYFLOAT', KEYS[2], '__T', cost)
end
redis.call('HSET', KEYS[4], 'c:' .. tenant, c, 'e:' .. tenant, le)
for i = 1, 3 do redis.call('PEXPIRE', KEYS[i], ttl) end
redis.call('PEXPIRE', KEYS[4], 60000)
return ok
`;

/**
 * The adaptive limiter with all per-epoch counters shared in Redis, so a tenant's
 * guarantee and the borrowing pool are global across gateway instances. One Lua call
 * per decision. Demand estimates are derived locally (and identically) by every
 * gateway from the previous epochs' shared arrival counts.
 */
export class RedisAdaptiveLimiter implements Limiter {
  readonly name = 'redis-adaptive';
  private plan: AdaptivePlanner;
  private epoch: number | null = null;

  constructor(private redis: Redis, cfg: AdaptiveConfig, private prefix = 'dc:ad') {
    this.plan = new AdaptivePlanner(cfg);
  }

  private async advance(e: number) {
    if (this.epoch === null) {
      this.epoch = e;
      this.plan.endEpoch(await readArrivals(this.redis, `${this.prefix}:${e - 1}:a`));
      return;
    }
    for (let k = Math.max(this.epoch, e - 50); k < e; k++) {
      this.plan.endEpoch(await readArrivals(this.redis, `${this.prefix}:${k}:a`));
    }
    this.epoch = e;
  }

  async admit(req: AdmitRequest): Promise<AdmitResult> {
    const now = req.now ?? Date.now();
    const cost = req.cost ?? 1;
    const e = Math.floor(now / this.plan.epochMs);
    if (this.epoch === null || e > this.epoch) await this.advance(e);
    this.plan.ensure(req.tenantId);
    const prot: (string | number)[] = [];
    for (const id of this.plan.ids()) prot.push(id, this.plan.protect(id));
    const p = this.prefix;
    const ok = await this.redis.eval(
      ADAPTIVE_LUA, 4, `${p}:${e}:a`, `${p}:${e}:u`, `${p}:${e}:b`, `${p}:credit`,
      req.tenantId, cost, this.plan.g(req.tenantId), this.plan.borrowCap(req.tenantId),
      this.plan.perEpoch, e, Math.max(5000, this.plan.epochMs * 60), prot.length / 2, ...prot,
    );
    return ok === 1
      ? { allowed: true, retryAfterMs: 0, reason: 'ok' }
      : { allowed: false, retryAfterMs: this.plan.epochMs - (now % this.plan.epochMs), reason: 'rate-limited' };
  }
}
