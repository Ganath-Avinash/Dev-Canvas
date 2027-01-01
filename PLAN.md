# Dev Canvas: Build Plan

Confirmed: **solo, 6 weeks, AWS free tier for the demo, Docker Compose for all experiments.** The repo started empty, so everything is greenfield.

## 1. Goal and what "done" means

| Deliverable | Done when |
|---|---|
| Course project | One-command Docker Compose start, 2+ backend instances, live multi-tenant whiteboard, Grafana dashboard, README with architecture diagram |
| Research paper | 4 limiters compared on 4 workloads, repeated runs with confidence intervals, related work, 6 to 8 page draft |
| Interview asset | Public demo link, results chart, kill-an-instance recovery demo, 60-second limiter pitch |

**Principle:** the whiteboard is the workload, the limiter is the contribution. Spend about 25% of time on the product (weeks 1 to 2) and the rest on the limiter, experiments and paper.

## 2. Architecture

```
Browser (React + tldraw + Yjs client)
        | WebSocket
   Load balancer (nginx / ALB)
        |
 Gateway instances x N (Fastify + y-websocket style sync)
   |-- Limiter client (interface: admit(tenant, class, cost))
   |-- Redis pub/sub (fan out updates across instances)
   |-- Redis + Lua (limiter state, atomic decisions)
   |-- Postgres (tenants, users, boards, Yjs snapshots)
        |
 Prometheus scrapes gateways and Redis -> Grafana
 Load generator (k6 / Locust) -> drives experiments
```

Message classes used by the limiter: `doc-op` (must deliver), `presence` (cursor, droppable or coalescable), `control` (join, auth).

## 3. Tech stack (keep what the plan chose, cut what is not the point)

- Frontend: React, TypeScript, Tailwind, **tldraw** (do not build a canvas).
- Realtime: **Yjs** over WebSockets, Redis pub/sub between instances.
- Backend: Node.js + Fastify, TypeScript.
- Limiter: TypeScript with Redis Lua scripts. A pure-function core makes the algorithms easy to simulate offline too.
- Data: PostgreSQL (metadata, snapshots), Redis.
- Testing: Vitest, k6 for load (Locust for workload shaping if preferred), Playwright for one e2e.
- Ops: Docker Compose, GitHub Actions, Prometheus and Grafana, Terraform or plain AWS console for the demo.

## 4. Repo structure

```
Dev-Canvas/
  apps/web/            React client
  apps/gateway/        Fastify + Yjs sync + limiter client
  packages/limiter/    algorithms behind one interface + Lua scripts
  packages/shared/     types, message classes
  bench/               workload generator, experiment runner, analysis notebooks
  deploy/              docker-compose.yml, prometheus, grafana, terraform/
  docs/                architecture, ADRs, paper/ (LaTeX or Markdown)
  PLAN.md  README.md
```

## 5. Phases and milestones (6 weeks, 6 phases)

Confirmed by Luna: **6 weeks, solo, AWS free tier for the demo, Docker Compose for experiments.** One phase per week.

| Week | Phase | Milestone (exit check) | Status |
|---|---|---|---|
| 1 | **1. Foundations + minimal product** | Monorepo, CI, Compose, tenants and boards, tldraw + Yjs live sync, live cursors, snapshot persistence. Two browsers edit one board | **Done** |
| 2 | **2. Distributed backend** | 2 gateways behind nginx, Redis pub/sub fan-out, tenant isolation, Redis token-bucket baseline, Prometheus metrics | **Done** (see gaps below) |
| 3 | **3. Limiter framework + adaptive limiter** | Sliding window and max-min fair behind the `Limiter` interface; adaptive limiter (guarantee, pool, EWMA demand, reclamation); property tests | **Done** |
| 4 | **4. Workloads + experiment harness** | Generators for steady, bursty, idle-then-return, noisy-neighbour; one script runs every algorithm x workload and writes CSV and plots | |
| 5 | **5. Experiments + AWS** | 10+ runs per cell with confidence intervals, ablations, central vs local-cache enforcement; demo deployed on AWS, Grafana dashboard | |
| 6 | **6. Paper + polish** | Full paper draft, README with results chart, recovery demo, buffer | |

Write the paper's related-work section alongside Phase 3 to 5, not at the end. If time runs short, cut: local-cache study, presence-class policy, AWS confirmation run. Never cut the harness or baselines.

**Phase 3 notes:** all four limiters implement one `Limiter` interface, run on an injectable clock, and have Redis-backed versions (one Lua call per decision, counters shared by every gateway). The gateway picks one with `LIMITER=token-bucket|sliding-window|max-min|adaptive`, with per-tenant guarantees from `GUARANTEES` (JSON) and a default for new tenants from `DEFAULT_GUARANTEE_PER_SEC`. Cursor updates get their own small budget so they never use up document capacity. Document operations over the limit wait in a per-connection queue and are retried in order; if the queue overflows the client is disconnected and resyncs. If the limiter backend fails the gateway fails open. Tests cover the guarantee (zero violations next to a 1000/s flooder), the capacity bound, borrowing, fairness among borrowers, reclamation within two epochs, and the same checks through two limiter instances sharing Redis.

Limits to state in the paper: presence is budgeted separately, so it is outside the adaptive capacity accounting. Unlisted tenants get the default guarantee, so guarantees can be oversubscribed if more tenants appear than capacity / default allows. Demand estimates come from the previous epoch's shared counts, so a tenant created mid-epoch on another gateway is protected from the next epoch on.

**Known gaps in Phases 1 and 2 (carry into later weeks):**
- Kill-an-instance recovery is not yet tested end to end (clients reconnect through y-websocket, but no test kills a gateway).
- `/auth/dev-login` lets anyone mint a token for any tenant. Fine for development, replace before a public demo.
- The Docker images and Compose file are written and YAML-checked but were not built in the sandbox (no Docker daemon there). Run `npm run up` once to confirm.
- Persistence is a debounced snapshot (0.5 s), so a crash can lose the last half second.

## 6. Rate limiter design

**Interface:** `admit({tenantId, class, cost, now}) -> {allowed, retryAfterMs, reason}`. All four algorithms implement it so they swap by config.

**Adaptive limiter (proposed):**
1. Each tenant has a guaranteed rate `g_i`. Sum of guarantees is at most capacity `C`.
2. Spare capacity `C - sum(used_i up to g_i)` forms a shared pool.
3. A tenant above its guarantee draws from the pool, weighted by estimated demand.
4. Demand estimator: EWMA of arrivals per window plus a burst detector (short window vs long window ratio).
5. Reclamation: when a tenant with unused guarantee becomes active, borrowed tokens are revoked, with a worst-case bound of about one refill interval (state and test it).
6. Class policy: `doc-op` is shed last, `presence` is coalesced or dropped first.

**Enforcement:** atomic Lua script per decision on Redis (central). Variant B keeps a local token cache with periodic sync to reduce round trips.

**Baselines:** fixed token bucket per tenant, sliding window counter, max-min fair allocation (no minimum guarantee awareness).

## 7. Testing and benchmarks

- **Unit:** each algorithm against a fake clock; property tests for "minimum never violated" and "total never exceeds capacity".
- **Integration:** two gateways, kill one mid-session, clients reconnect without losing ops.
- **Experiments:** metrics are legitimate rejection rate, mean and p95 delivery latency, utilisation, Jain's fairness index, minimum-allocation violations, reclamation time.
- **Rigor:** fixed Compose resource limits, documented hardware, warm-up period, at least 10 seeds per cell, 95% confidence intervals, a fairness vs utilisation Pareto chart.
- **Hypotheses (write before running):** reclamation under 200 ms, Jain index at least 0.9, zero guarantee violations, lower legitimate rejection than token bucket under bursty load.

## 8. Cloud deployment

- **Experiments:** Docker Compose on a single machine, reproducible with `make bench`.
- **Demo:** AWS (assumed): ECS Fargate or one EC2 running Compose, RDS Postgres (or container), ElastiCache Redis, ALB with WebSocket support, Prometheus and Grafana on the same host. Keep a teardown script to stay inside free-tier credits.
- **Scaling story for the report:** 1, 2 and 4 gateway instances, show throughput and p95 latency.

## 9. How the work feeds the paper

| Paper section | Source in the build |
|---|---|
| Introduction and RQ | Plan PDF research question, hypotheses in section 7 |
| Related work | Weeks 3 to 5 reading: mClock, HTB, DRF, K8s APF, Envoy global rate limiting. Include a paragraph on how this differs |
| System design | docs/ architecture and ADRs, section 6 of this plan |
| Evaluation | `bench/` CSVs and plots, generated, not hand-made |
| Threats to validity | Synthetic workloads, single-machine containers, small scale |
| Artifact | Repo tag with Compose and seeds so results are reproducible |

Realistic target: a workshop or student-symposium paper. Claim the class-aware admission and the reclamation bound as the distinctive parts, not the borrowing idea itself.

## 10. Risks

| Risk | Mitigation |
|---|---|
| Scope creep into whiteboard features | Use tldraw defaults, freeze features after week 1 |
| Experiments squeezed at the end | Harness built in week 4 at the latest, baselines first |
| Novelty challenged | Own the prior art in related work; state the differences plainly |
| Cloud costs | Experiments local, demo torn down after use |
| Noisy results | Repeated runs, confidence intervals, report variance |

## 11. Open questions for Luna

Still useful: the paper venue and its deadline, and whether the course has a rubric to map to.
