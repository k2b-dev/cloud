---
title: Verify identity performance
navTitle: Identity performance
section: Contributing
order: 1310
description: Measure JWT search latency and verify identity I/O with real authentication.
tags: [identity, jwt, performance, testing]
updated: 2026-09-04
---

# Verify identity performance

Use the repository benchmark to check whether JWT authentication and delegated
search meet their identity I/O budgets and record latency. A passing crypto microbenchmark
alone does not establish this: the active-key transaction and current-user
queries must also run.

## Run the isolated benchmark

From the repository root, with dependencies installed and Docker running:

```bash
bun apps/cloud/services/core/scripts/bench-identity.ts
```

The runner requires the existing local images `cloud-app-core:latest`,
`postgres:15-alpine`, and `valkey/valkey:8-alpine`. It never pulls images or
starts the development stack. The Core image supplies Bun; a read-only mount
supplies the current working tree, including uncommitted code.

Three temporary containers share one offline network namespace. PostgreSQL
uses temporary in-memory storage; Redis persistence is disabled. No host port
is published, and no development database, Redis key, or running Cloud service
is modified. Normal completion and assertion failures remove these containers.
If the runner is forcibly terminated, inspect and remove only the containers
with that run's exact `cloud-identity-bench-<UUID>` prefix.

The output directory contains:

- `environment.json`: image IDs, source revision, benchmark mode, sample count, and topology;
- `report.json`: raw samples, percentiles, query counts, stage timings, and the
  acceptance result. Incomplete runs are marked `completed: false` and cannot
  establish acceptance. A failed Core HTTP request includes `failedRequest`
  with the case, status, elapsed time, stage timings, I/O counts, and any
  signer error class/code. Signer error messages and SQL contents are not recorded.
  The complete report also identifies Core/provider process IDs and records a
  separate signing-guard failure/recovery probe.

Keep the artifacts from every measured run, including failures. Retain the
working-tree diff alongside the source revision when testing uncommitted code.

Container isolation does not reserve CPU time. Use a quiet host for acceptance;
record other running workloads. Stopping a shared development stack requires
maintainer approval and restoration of its previous running services afterward.
Do not treat an HTTP error as a latency sample or retry it into a passing run.

## Understand the measurements

The default run takes 200 JWT samples for each of six cases: dispatcher and
end-to-end search with 1, 8, and 30 providers, after 20 warm-ups per case.
A shorter smoke test can use `IDENTITY_BENCH_SAMPLES=20`; it is marked
ineligible for full I/O acceptance.

The runner measures JWT authentication, current-actor queries, guarded signing
and target-bound invocation tokens. Its `passes` field covers identity I/O;
`latencyGate` is not evaluated. Report latency separately from the I/O result.

| Case | Included work |
| --- | --- |
| Dispatcher | HTTP into Core, authentication, signing guard, token creation, request construction, validation, and merging; provider work returns immediately. |
| End-to-end | All dispatcher work plus HTTP to providers, real target authentication and current-user queries, and 5 ms of controlled provider work. |
| Crypto microbenchmark | Cached production RS256 signing and verification, measured separately without the database guard. |

Every provider must contribute one valid merged resource; an error or omitted
provider cannot masquerade as a faster result. Provider concurrency remains
bounded at eight. By default, Core and providers run in separate Bun processes
(`IDENTITY_BENCH_TOPOLOGY=split`). All provider fixtures share one provider
process and its SQL pool; this is not one deployed process per application.
The provider process receives no identity-key encryption key. Both processes
use the same PostgreSQL protocol meter and isolated Redis server.

Discovery is fixed in memory. Real domain queries, gateway routing, production
load, and cross-host network latency are outside this benchmark's scope.
Provider configuration, telemetry snapshots, and cache warm-ups use loopback
control requests outside the timed search. Every measured search still includes
its complete authentication and provider work.

This is explicitly a warm-cache check. It refreshes the real signer and runtime
configuration caches outside timed requests every 30 seconds, before their
60-second expiry. It does not discard slow samples or retry failed measurements.
Cold starts, cache refresh costs, and rotation require separate operational
observations. Stage timings are diagnostic: guarded signing includes the signing
batch, so those durations must not be added together.
`targetVerification` and `targetActor` are sums of elapsed time across providers,
which can overlap. They locate work; they are not extra sequential search latency.

## Diagnose overhead

Use these modes to investigate a failure without changing production code:

```bash
IDENTITY_BENCH_MODE=profile bun apps/cloud/services/core/scripts/bench-identity.ts
IDENTITY_BENCH_MODE=direct-postgres bun apps/cloud/services/core/scripts/bench-identity.ts
IDENTITY_BENCH_TOPOLOGY=shared bun apps/cloud/services/core/scripts/bench-identity.ts
```

`profile` writes a Bun CPU profile of the Core process beside the report; it
does not profile a separate provider process. Profiling itself affects timings.
`direct-postgres` bypasses only the PostgreSQL protocol meter; it still
runs real authentication, key guards, signing, provider calls and Redis checks,
but cannot assert PostgreSQL query counts. Compare it with a normal run on the
same quiet host to assess the meter's contribution.

Both modes record `configuration.acceptanceEligible: false` and `passes: false`.
A zero exit status means the diagnostic run completed its applicable correctness
checks, not that performance was accepted. Normal measurement remains the default
(`IDENTITY_BENCH_MODE=measure`). No mode changes the JWT algorithm or deadlines.

`shared` runs the identical provider handlers in Core's process. To compare
topologies, fix the order before
running, for example shared/split, split/shared, shared/split. Keep all six
reports and compare each topology's three complete runs. Do not choose a
topology or discard a run just because it produces a passing number.

After the timed cases, the runner holds a conflicting lock on the active signing
key. Search must return 503 without dispatching a provider. After releasing the
lock and waiting for issuance to settle, another real JWT search must pass all
normal result and I/O assertions. This probe is not a latency sample. It verifies
that signing failures prevent dispatch and that service resumes after recovery.

## Check identity I/O budgets

PostgreSQL protocol instrumentation checks every measured request. Redis client
observers are independently checked against Redis server command counters;
telemetry reads happen outside the timed interval.
Asynchronous writes to `logging.entries` are counted separately from request
identity queries. Logging remains
enabled and its timing effects are not removed from the samples.

| JWT work | Required measured count |
| --- | --- |
| Core session and actor resolution | One PostgreSQL query |
| Shared signing guard | One `BEGIN`, one transaction-local timeout statement, one active-key query, one `COMMIT` |
| Target authentication | One current-user query per provider in the end-to-end case |
| Mandate queries, Redis session reads, and warm JWKS requests | Zero |
| Per-provider signing queries or network requests | Zero |

The signing guard is constant per search, not zero-cost: its four database
commands are included in the gate. If a run fails, inspect the raw samples,
authentication/signing stages, and host load before changing the implementation.
Do not weaken revocation, remove the database timeout, or relax the threshold to
obtain a pass. A local I/O pass is not a production latency guarantee. Deployment verification still follows
[Identity key operations](/en/docs/operations/identity-key-operations).
