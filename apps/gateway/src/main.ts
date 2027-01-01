import { Redis } from 'ioredis';
import { RedisTokenBucketLimiter, TokenBucketLimiter } from '@dev-canvas/limiter';
import { buildGateway } from './server';
import { MemoryStore, PgStore } from './store';

const env = process.env;
const num = (v: string | undefined, d: number) => (v ? Number(v) : d);

const secret = env.JWT_SECRET ?? 'dev-secret-change-me';
if (env.NODE_ENV === 'production' && secret === 'dev-secret-change-me') throw new Error('Set JWT_SECRET');

let store = new MemoryStore() as MemoryStore | PgStore;
if (env.DATABASE_URL) { const pg = new PgStore(env.DATABASE_URL); await pg.init(); store = pg; }

const cfg = { capacity: num(env.RATE_CAPACITY, 200), refillPerSec: num(env.RATE_REFILL_PER_SEC, 100) };
const limiter = env.REDIS_URL
  ? new RedisTokenBucketLimiter(new Redis(env.REDIS_URL), cfg)
  : new TokenBucketLimiter(cfg);

const gw = await buildGateway({
  secret, store, limiter,
  redisUrl: env.REDIS_URL,
  instanceId: env.INSTANCE_ID,
  devLogin: env.DEV_LOGIN !== '0',
});
const port = num(env.PORT, 3001);
await gw.app.listen({ port, host: '0.0.0.0' });
console.log(`gateway ${env.INSTANCE_ID ?? ''} listening on :${port} limiter=${limiter.name} store=${store.constructor.name}`);

for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, async () => { await gw.close(); process.exit(0); });
