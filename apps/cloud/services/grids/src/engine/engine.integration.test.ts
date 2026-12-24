import { afterAll } from "bun:test";
import { createRsqlClient } from "@k2b/rsql";
import { suiteFor, testInfra } from "../../../../../../scripts/fixtures/test-infra";
import { auditImagesSuite } from "./audit-images.suite";
import { automationSuite } from "./automation.suite";
import { filesSuite } from "./files.suite";
import { integritySuite } from "./integrity.suite";
import { noOverlapSuite } from "./no-overlap.suite";
import { pageSuite } from "./page.suite";
import { propertySuite } from "./property.suite";
import { recipeSuite } from "./recipe.suite";
import { RsqlHost } from "./rsql-store";
import { rulesSuite } from "./rules.suite";
import { schemaChangeSuite } from "./schema-change.suite";
import { sumsSuite } from "./sums.suite";
import { tableLifetimesSuite } from "./table-lifetimes.suite";
import { trashSuite } from "./trash.suite";
import { uniqueRulesSuite } from "./unique-rules.suite";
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
  // Six deletes at a time: one after the other took longer than a hook's 5 s, and rsql gets no burst of every namespace
  // at once. Measured on the test VM (5 runs, 226 namespaces): p50 2.9 s, max 3.8 s; the budget is that max with room
  // for a busier runner.
  afterAll(async () => {
    const all = await client.namespaces.listAll();
    if (!all.ok) return;
    // Bases and their backups share the prefix.
    const next = all.data
      .map((ns) => ns.name)
      .filter((name) => name.startsWith(prefix))
      .values();
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        for (const name of next) await client.namespaces.delete(name);
      }),
    );
  }, 10_000);
  auditImagesSuite(host);
  rulesSuite(host);
  noOverlapSuite(host);
  uniqueRulesSuite(host);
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
