import { afterAll } from "bun:test";
import { createRsqlClient } from "@k2b/rsql";
import { suiteFor, testInfra } from "../../../../scripts/fixtures/test-infra";
import { automationSuite } from "./automation.suite";
import { filesSuite } from "./files.suite";
import { integritySuite } from "./integrity.suite";
import { pageSuite } from "./page.suite";
import { propertySuite } from "./property.suite";
import { recipeSuite } from "./recipe.suite";
import { RsqlHost } from "./rsql-store";
import { rulesSuite } from "./rules.suite";
import { schemaChangeSuite } from "./schema-change.suite";
import { sumsSuite } from "./sums.suite";
import { tableLifetimesSuite } from "./table-lifetimes.suite";
import { trashSuite } from "./trash.suite";
import { writePathsSuite } from "./write-paths.suite";

// The same suites as engine.test.ts, against released rsql (generated triggers, FTS5, ALTER, import).
suiteFor("rsql")("Grids engine on rsql", () => {
  // Nothing connects before a test runs, so a skipped suite needs no reachable target.
  const client = createRsqlClient({
    url: testInfra.rsql ?? "http://127.0.0.1:9",
    token: process.env.RSQL_API_TOKEN ?? "cloud-code-test-token",
  });
  const prefix = `grids_test_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const host = new RsqlHost(client, prefix);
  // one delete after the other: with every suite's bases this takes longer than a hook's default 5 s on a busy runner
  afterAll(async () => {
    const all = await client.namespaces.listAll();
    if (!all.ok) return;
    // Bases and their backups share the prefix.
    for (const ns of all.data) if (ns.name.startsWith(prefix)) await client.namespaces.delete(ns.name);
  }, 60_000);
  rulesSuite(host);
  sumsSuite(host);
  tableLifetimesSuite(host);
  propertySuite(host);
  recipeSuite(host);
  automationSuite(host);
  integritySuite(host);
  filesSuite(host);
  trashSuite(host);
  schemaChangeSuite(host);
  pageSuite(host);
  writePathsSuite(host);
});
