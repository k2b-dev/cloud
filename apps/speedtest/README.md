# Speedtest

Speedtest measures an internet connection in the browser or from the command
line, against a server you run yourself. It is part of the
[k2b monorepo](../../README.md).

`@k2b/speedtest` contains the shared measurement engine, public DE/EN website,
Node/Bun CLI and an independent Bun HTTP service. It uses `@k2b/ui` and
`@k2b/ssr`; it needs no Cloud runtime, account, database or cache.

From the repository root, after preparing workspace dependencies:

```bash
bun run --cwd packages/ui build
bun apps/speedtest/scripts/build.ts
SPEEDTEST_PUBLIC_URL=http://127.0.0.1:8080 bun apps/speedtest/dist/server.js
```

Open `http://127.0.0.1:8080/de` or `/en`. The public URL identifies the
measurement server, canonical SEO links and script commands; set it to the
actual HTTPS origin in production. In another terminal, run:

```bash
node apps/speedtest/dist/cli.js --server http://127.0.0.1:8080 --json
```

`--help` lists build, server and CLI options. Each source IP (IPv6 /64) may
start two tests in a rolling minute; cancelled starts count. Capacity defaults
admit one test at a time. Measure and configure the host's bandwidth budget
before making it public.

See [Run a speedtest server](../cloud/docs/docs/en/operations/speedtest-server.md)
for HTTPS ingress, capacity, privacy, optional UDP and result definitions.
