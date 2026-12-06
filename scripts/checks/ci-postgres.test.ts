import { expect, test } from "bun:test";
import { workspaceRoot } from "../workspace";
import { bypassesPostgresReadiness, rule } from "./ci-postgres";

test("current CI uses the database-ready PostgreSQL wrapper", async () => {
  expect(await rule.run({ workspaceRoot, fix: false, flags: new Set() })).toEqual([]);
});

test("rejects direct SQL and server-only readiness, including continued commands", () => {
  for (const command of [
    "docker exec postgres psql -U cloud -d cloud_test -c 'SELECT 1'",
    'docker exec "$POSTGRES_CONTAINER" psql -h 127.0.0.1 -U cloud -d cloud_test',
    "until docker exec postgres pg_isready -d cloud_test; do sleep 1; done",
    ["docker exec ", "      postgres psql -d cloud_test"].join("\\\n"),
    "docker exec postgres sh -c 'psql -d cloud_test'",
  ])
    expect(bypassesPostgresReadiness(command)).toBe(true);
});

test("allows the wrapper, container health checks, diagnostics and comments", () => {
  for (const command of [
    ".github/psql.sh postgres cloud cloud_test -c 'CREATE EXTENSION pg_textsearch'",
    "docker run --health-cmd 'pg_isready -U cloud -d cloud_test' image",
    'docker exec "$POSTGRES_CONTAINER" sh -c \'stat -f "$PGDATA"\'',
    "# docker exec postgres psql -d cloud_test\n.github/psql.sh postgres cloud cloud_test -c 'SELECT 1'",
  ])
    expect(bypassesPostgresReadiness(command)).toBe(false);
});
