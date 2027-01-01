# Dev Canvas

A multi-tenant, real-time collaborative whiteboard on a horizontally scaled backend, built as the workload for a **demand-aware adaptive rate limiter** (the research contribution). See [PLAN.md](PLAN.md) for the 6-week plan and status.

## Run it

```bash
npm install
# Terminal 1: gateway (in-memory store, in-memory limiter)
npm run dev:gateway
# Terminal 2: web
npm run dev:web        # http://localhost:5173
```

Full stack (2 gateways, Redis, Postgres, nginx, Prometheus, Grafana):

```bash
npm run up             # web on http://localhost:8080, Grafana :3000, Prometheus :9090
```

Open two browser windows, enter the same workspace name (tenant), pick the same board, and draw.

## Tests

```bash
redis-server --port 6379 &      # needed for the cluster and Redis limiter tests
REDIS_URL=redis://localhost:6379 npm test
npm run typecheck
```

## Layout

| Path | What |
|---|---|
| `apps/web` | React + tldraw client, Yjs binding, live cursors |
| `apps/gateway` | Fastify WebSocket gateway: auth, rooms, Redis relay, limiter hook, metrics |
| `packages/limiter` | `Limiter` interface: token bucket, sliding window, max-min fair, adaptive (in-memory and Redis/Lua), class-aware wrapper, seeded workload simulator |
| `packages/shared` | Shared types |
| `deploy/` | Dockerfiles, Compose, nginx, Prometheus |
| `bench/` | Workload generator and experiments (Phase 4) |

## Choosing a rate limiter

```bash
LIMITER=adaptive CAPACITY_PER_SEC=400 GUARANTEES='{"acme":100}' DEFAULT_GUARANTEE_PER_SEC=20 npm run dev:gateway
```
`LIMITER` is `token-bucket`, `sliding-window`, `max-min` or `adaptive`. With `REDIS_URL` set, decisions are shared across gateways.
