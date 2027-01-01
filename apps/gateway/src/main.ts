import { Redis } from 'ioredis';
import { createLimiter, type LimiterKind } from '@dev-canvas/limiter';
import { buildGateway } from './server';
import { MemoryStore, PgStore } from './store';

const env = process.env;
const num = (v: string | undefined, d: number) => (v ? Number(v) : d);

const secret = env.JWT_SECRET ?? 'dev-secret-change-me';
if (env.NODE_ENV === 'production' && secret === 'dev-secret-change-me') throw new Error('Set JWT_SECRET');

let store = new MemoryStore() as MemoryStore | PgStore;
if (env.DATABASE_URL) { const pg = new PgStore(env.DATABASE_URL); await pg.init(); store = pg; }

// LIMITER picks the algorithm. Capacity and guarantees only matter for max-min and adaptive.
const kind = (env.LIMITER ?? 'token-bucket') as LimiterKind;
const limiter = createLimiter({
  kind,
  redis: env.REDIS_URL ? new Redis(env.REDIS_URL) : undefined,
  capacityPerSec: num(env.CAPACITY_PER_SEC, 400),
  perTenantRatePerSec: num(env.RATE_REFILL_PER_SEC, 100),
  burst: num(env.RATE_CAPACITY, 200),
  guarantees: env.GUARANTEES ? JSON.parse(env.GUARANTEES) : {}, // e.g. {"acme":100,"globex":50}
  defaultGuaranteePerSec: num(env.DEFAULT_GUARANTEE_PER_SEC, 20),
  epochMs: num(env.EPOCH_MS, 100),
  presenceRatePerSec: num(env.PRESENCE_RATE_PER_SEC, 30),
  presenceBurst: num(env.PRESENCE_BURST, 60),
});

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
