#!/usr/bin/env bun
import { Database } from "bun:sqlite";
import { parseArgs } from "node:util";
import { connectRsql } from "@k2b/cloud/services/rsql";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { createRsqlClient } from "@k2b/rsql";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../scripts/fixtures/platform";
import { requireInfraUrl, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";
import { GridsBase, verify } from "../src/engine/base";
import { bootstrap } from "../src/engine/ddl";
import { frozenClock } from "../src/engine/engine.test-fixture";
import type { BaseSchema } from "../src/engine/model";
import { unwrap } from "../src/engine/rsql-store";
import type { BaseStore } from "../src/engine/store";
import { GRIDS_RSQL_BUDGETS, PlatformHost } from "../src/v2/platform-store";
import { IMPORT_INSTALL_MS } from "../src/v2/transfer-jobs";
import { withTransferFiles } from "../src/v2/transfer-scratch";

const { values } = parseArgs({
  options: {
    samples: { type: "string", default: "5" },
    ratio: { type: "string", default: "0.94" },
    help: { type: "boolean" },
  },
});
if (values.help) {
  console.log(
    "Usage: CLOUD_TEST_*=… bun --no-env-file packages/grids/scripts/measure-import-search.ts [--samples 5] [--ratio 0.94]\nMeasures the real protected import/verify install and its search rebuild/completion on four text-heavy tables. Default fixture uses at least 94% of the default 1 GiB quota. Use multiple bounded runs for 20 p50/p95 samples. Removes only its own disposable namespaces and files.",
  );
  process.exit(0);
}
const samples = Number(values.samples),
  ratio = Number(values.ratio);
if (!Number.isSafeInteger(samples) || samples < 1 || !(ratio > 0 && ratio <= 0.95))
  throw new Error("Use positive samples and a fixture ratio in (0, 0.95].");
const quota = 1_073_741_824; // Default grids.v2_base_bytes.
const id = crypto.randomUUID();
const schema: BaseSchema = {
  version: 1,
  tables: Array.from({ length: 4 }, (_, n) => ({
    name: `notes${n}`,
    label: `Notes ${n}`,
    fields: [{ name: "text", type: "text" }],
    rules: { search: ["text"] },
  })),
};
const percentile = (times: number[], p: number) => [...times].sort((a, b) => a - b)[Math.ceil(times.length * p) - 1]!;
const database = await useMigratedDatabase("grids_import_search_measure");
clearProcessApplicationId();
bindProcessApplicationId("grids");
const url = new URL(requireInfraUrl("rsql"));
const client = createRsqlClient({ url: url.toString(), token: process.env.RSQL_API_TOKEN ?? "cloud-code-test-token" });
await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
await writeKey("rsql.allowed_targets", [url.hostname]);
await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
const host = new PlatformHost(async () => quota);
try {
  await withTransferFiles(async ({ input }) => {
    const source = new Database(input);
    const counts = schema.tables.map(() => 0);
    let bytes = 0;
    try {
      source.run("PRAGMA journal_mode = OFF");
      source.run("PRAGMA foreign_keys = ON");
      source.run(`PRAGMA max_page_count = ${quota / 4096}`);
      for (const statement of bootstrap(schema)) source.query(statement.sql).run(...(statement.params ?? []));
      source.run("INSERT INTO grids_meta(key,value) VALUES ('expect','1')");
      source.query("UPDATE grids_context SET actor=?,now=? WHERE id=1").run("account:measurement", frozenClock()());
      // Many searchable token positions and full audit snapshots; no binary padding or unused freelist.
      const vocabulary = Array.from({ length: 1024 }, (_, n) => `term${String(n).padStart(4, "0")}`).join(" ");
      let turn = 0;
      while (bytes < quota * ratio) {
        const table = turn++ % schema.tables.length;
        const name = schema.tables[table]!.name;
        const insert = source.query(`INSERT INTO "${name}"(id,text,created_at,created_by,updated_at,updated_by) VALUES (?,?,?, ?,?,?)`);
        source.transaction(() => {
          for (let n = 0; n < 128; n++) {
            const record = counts[table]! + 1;
            counts[table] = record;
            insert.run(
              record,
              `${name} record${record} ${vocabulary}`,
              frozenClock()(),
              "account:measurement",
              frozenClock()(),
              "account:measurement",
            );
          }
        })();
        const pages = source.query<{ page_count: number }, []>("PRAGMA page_count").get()!.page_count;
        bytes = pages * 4096;
      }
      source.run("UPDATE grids_context SET actor=NULL,now=NULL WHERE id=1");
      source.run("DELETE FROM grids_meta WHERE key='expect'");
    } finally {
      source.close();
    }
    console.log(
      JSON.stringify({
        kind: "fixture",
        quota,
        bytes: Bun.file(input).size,
        ratio: bytes / quota,
        tables: counts,
        tokensPerRow: 1024,
        installBudgetMs: IMPORT_INSTALL_MS,
        searchBudgetMs: GRIDS_RSQL_BUDGETS.exportMs,
      }),
    );
    const totals: number[] = [],
      rebuilds: number[] = [];
    for (let sample = 0; sample < samples; sample++) {
      const object = `${id}:g0.measure${sample}`;
      let rebuildStart: number | undefined;
      let rebuildMs: number | undefined;
      const turns: number[] = [];
      class MeasurementHost extends PlatformHost {
        override async open(name: string, signal?: AbortSignal): Promise<BaseStore> {
          if (signal && rebuildStart === undefined) rebuildStart = performance.now();
          const store = await super.open(name, signal);
          const transaction = store.transaction.bind(store);
          store.transaction = async (statements) => {
            if (statements.some((s) => s.sql.startsWith("DROP TRIGGER"))) turns.push(statements.length);
            return transaction(statements);
          };
          return store;
        }
        override async finishErasure(name: string, signal: AbortSignal) {
          await super.finishErasure(name, signal);
          if (rebuildStart === undefined) throw new Error("The search timing start was not observed.");
          rebuildMs = performance.now() - rebuildStart;
        }
      }
      const measured = new MeasurementHost(async () => quota, AbortSignal.timeout(IMPORT_INSTALL_MS));
      const start = performance.now();
      try {
        const imported = await GridsBase.open(await measured.importFile(object, Bun.file(input).stream()), frozenClock());
        await verify(imported);
        await imported.store.transaction([
          { sql: "DELETE FROM grids_meta WHERE key IN ('retired','backup','expect')" },
          {
            sql: "INSERT INTO grids_meta(key,value) VALUES ('events_sent',CAST((SELECT coalesce(max(id),0) FROM grids_audit) AS TEXT)) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
          },
        ]);
        const installMs = performance.now() - start;
        if (rebuildMs === undefined || turns.length !== schema.tables.length || turns.some((n) => n !== 9))
          throw new Error("Expected one nine-statement transaction for each index.");
        const db = await connectRsql(GRIDS_RSQL_BUDGETS).database(object);
        const overview = unwrap(await db.overview.get(), "unavailable");
        const configuration = unwrap(await client.namespaces.get(db.name), "unavailable");
        if (configuration.config?.fts_secure_delete !== true) throw new Error("RSQL did not confirm FTS protection; measurement refused.");
        for (const [n, table] of schema.tables.entries()) {
          const [found] = await imported.store.query(
            `SELECT count(*) AS n FROM "${table.name}_search" WHERE "${table.name}_search" MATCH 'term0001'`,
          );
          if (found?.n !== counts[n]) throw new Error("The benchmark search index lost records.");
        }
        totals.push(installMs);
        rebuilds.push(rebuildMs);
        console.log(JSON.stringify({ kind: "sample", sample, installMs, rebuildMs, turns, destinationBytes: overview.storage.used_bytes }));
      } finally {
        await host.remove(object, { backup: false });
      }
    }
    for (const [phase, times] of [
      ["install", totals],
      ["rebuildAndCompletion", rebuilds],
    ] as const)
      console.log(
        JSON.stringify({
          kind: "summary",
          phase,
          samples,
          p50Ms: percentile(times, 0.5),
          p95Ms: percentile(times, 0.95),
          maxMs: Math.max(...times),
        }),
      );
  });
} finally {
  for (const object of await connectRsql(GRIDS_RSQL_BUDGETS).objects(id)) await host.remove(object, { backup: false });
  clearProcessApplicationId();
  await database.drop();
}
