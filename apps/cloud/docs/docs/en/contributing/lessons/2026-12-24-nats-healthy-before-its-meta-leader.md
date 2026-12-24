### The test cluster was healthy before it could create a stream

- **What happened:** The nightly NATS cluster job failed in about one of seven nights. The first request to create a stream got no answer within a second.
- **Root cause:** The health check asked `healthz?js-enabled-only=true`, which is true as soon as JetStream is switched on. The three nodes elected their meta leader up to four seconds later, and until then the cluster drops the request.
- **Error class:** A readiness check that proves less than the first caller needs.
- **Guard:** `compose.sync-test.yml` asks `healthz?js-meta-only=true`, which fails until the node follows a meta leader, so `docker compose up --wait` holds the tests back.
