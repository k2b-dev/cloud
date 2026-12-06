import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { workspaceRoot } from "../workspace";
import { bypassesPostgresReadiness, rule } from "./ci-postgres";

test("all current workflows use the database-ready PostgreSQL wrapper", async () => {
  expect(await rule.run({ workspaceRoot, fix: false, flags: new Set() })).toEqual([]);
});

test("rejects direct SQL and server-only readiness, including continued commands", () => {
  for (const command of [
    "docker exec postgres psql -U cloud -d cloud_test -c 'SELECT 1'",
    'docker exec "$POSTGRES_CONTAINER" psql -h 127.0.0.1 -U cloud -d cloud_test',
    "until docker exec postgres pg_isready -d cloud_test; do sleep 1; done",
    ["docker exec ", "      postgres psql -d cloud_test"].join("\\\n"),
    "docker exec postgres sh -c 'psql -d cloud_test'",
    "docker exec postgres sh -c '\n  psql -d cloud_test\n'",
    'docker exec postgres sh -ec "\n  psql -d cloud_test\n"',
    "docker exec postgres sh -c '\n  pg_isready -d cloud_test\n'",
    "docker compose exec postgres psql -d cloud_test",
    "docker compose -f compose.yml exec -T postgres psql -d cloud_test",
    "docker compose exec postgres sh -c '\n  psql -d cloud_test\n'",
  ])
    expect(bypassesPostgresReadiness(command)).toBe(true);
});

test("allows the wrapper, container health checks, diagnostics and comments", () => {
  for (const command of [
    ".github/psql.sh postgres cloud cloud_test -c 'CREATE EXTENSION pg_textsearch'",
    "docker run --health-cmd 'pg_isready -U cloud -d cloud_test' image",
    'docker exec "$POSTGRES_CONTAINER" sh -c \'stat -f "$PGDATA"\'',
    "# docker exec postgres psql -d cloud_test\n.github/psql.sh postgres cloud cloud_test -c 'SELECT 1'",
    'docker exec postgres sh -c \'\n  stat -f "$PGDATA"\n\'\n.github/psql.sh postgres cloud cloud_test -c "SELECT 1"',
    "docker compose exec postgres sh -c '\n  echo ready\n'",
    "docker exec postgres echo ready; .github/psql.sh postgres cloud cloud_test -c 'SELECT 1'",
    "docker compose exec postgres echo ready; .github/psql.sh postgres cloud cloud_test -c 'SELECT 1'",
  ])
    expect(bypassesPostgresReadiness(command)).toBe(false);
});

test("reports bypasses in every workflow, including nightly, release and new files", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-ci-postgres-"));
  try {
    await mkdir(join(root, ".github/workflows"), { recursive: true });
    const names = ["ci.yml", "nightly.yml", "release.yml", "future.yml", "future.yaml"];
    for (const name of names)
      await writeFile(
        join(root, ".github/workflows", name),
        JSON.stringify({ jobs: { probe: { steps: [{ run: "docker exec postgres psql -d cloud_test" }] } } }),
      );
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    expect(findings.map((finding) => basename(finding.file ?? "")).sort()).toEqual(names.sort());
    expect(findings.every((finding) => finding.message.includes("use .github/psql.sh"))).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
