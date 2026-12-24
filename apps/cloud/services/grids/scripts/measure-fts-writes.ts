#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { createRsqlClient } from "@k2b/rsql";
import { requireInfraUrl } from "../../../../../scripts/fixtures/test-infra";
import { GridsBase } from "../src/engine/base";
import { anna, frozenClock } from "../src/engine/engine.test-fixture";
import type { BaseSchema } from "../src/engine/model";
import { RsqlHost, unwrap } from "../src/engine/rsql-store";

const { values } = parseArgs({
  options: {
    rows: { type: "string", default: "100000" },
    samples: { type: "string", default: "20" },
    protection: { type: "string", default: "on" },
    help: { type: "boolean" },
  },
});
if (values.help) {
  console.log(
    "Usage: CLOUD_TEST_RSQL_URL=… bun --no-env-file apps/cloud/services/grids/scripts/measure-fts-writes.ts [--rows 100000] [--samples 20] [--protection on|off]\nMeasures engine writes with audit and a full-text index, protection on or off; deletes its own disposable namespaces.",
  );
  process.exit(0);
}
const rows = Number(values.rows);
const samples = Number(values.samples);
if (!Number.isSafeInteger(rows) || rows < 96 || !Number.isSafeInteger(samples) || samples < 20)
  throw new Error("Use at least 96 rows and 20 samples for p50/p95.");
const client = createRsqlClient({ url: requireInfraUrl("rsql"), token: process.env.RSQL_API_TOKEN ?? "cloud-code-test-token" });
const prefix = `grids_fts_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
const quota = 1_073_741_824; // Default grids.base_bytes.
const schema: BaseSchema = {
  version: 1,
  tables: [{ name: "note", label: "Notes", fields: [{ name: "text", type: "text" }], rules: { search: ["text"] } }],
};
const stamp = "(SELECT now FROM grids_context WHERE id = 1)";
const actor = "(SELECT actor FROM grids_context WHERE id = 1)";
const changes = `revision = revision + 1, updated_at = ${stamp}, updated_by = ${actor}`;
const percentile = (times: number[], p: number) => Number([...times].sort((a, b) => a - b)[Math.ceil(times.length * p) - 1]!.toFixed(2));

try {
  if (!["on", "off"].includes(values.protection!)) throw new Error("Choose --protection on or off.");
  for (const protection of [values.protection === "on"]) {
    class MeasurementHost extends RsqlHost {
      override async create(name: string) {
        const store = await super.create(name);
        const configured = unwrap(
          await client.namespaces.update(store.name, {
            journal_mode: "wal",
            busy_timeout: 5000,
            query_timeout: 30000,
            max_db_size: quota,
            foreign_keys: true,
            fts_secure_delete: protection,
          }),
          "unavailable",
        );
        if (configured.config?.fts_secure_delete !== protection)
          throw new Error("RSQL did not confirm the requested FTS protection mode; measurement refused.");
        return store;
      }
    }
    const host = new MeasurementHost(client, prefix);
    const base = await GridsBase.create(host, protection ? "protected" : "plain", schema, frozenClock());
    for (let at = 0; at < rows; at += 1000) {
      const data = Array.from(
        { length: Math.min(1000, rows - at) },
        (_, n) => `record${at + n + 1} ${"alpha beta gamma delta epsilon zeta eta theta ".repeat(6)}`,
      );
      await base.tx(anna, [
        {
          sql: `INSERT INTO note (id, text, created_at, created_by, updated_at, updated_by) SELECT ? + CAST(key AS INTEGER) + 1, value, ${stamp}, ${actor}, ${stamp}, ${actor} FROM json_each(?)`,
          params: [at, JSON.stringify(data)],
        },
      ]);
    }
    const overview = unwrap(await client.ns(base.store.name).overview.get(), "unavailable");
    const [indexed] = await base.store.query("SELECT count(*) AS n FROM note_search WHERE note_search MATCH 'alpha'");
    if (indexed?.n !== rows) throw new Error("The benchmark must exercise a populated full-text index.");
    console.log(JSON.stringify({ protection, rows, usedBytes: overview.storage.used_bytes, indexedRows: indexed.n }));
    const times = { batch96: [] as number[], updateAll: [] as number[], deleteAll: [] as number[] };
    for (let sample = 0; sample < samples; sample++) {
      // Each sample starts from the same data/index/audit size; copies and cleanup are outside the timer.
      const copy = await base.store.duplicate(`sample_${sample}`);
      const current = await GridsBase.open(copy, frozenClock());
      try {
        let start = performance.now();
        await current.tx(
          anna,
          Array.from({ length: 96 }, (_, n) => ({
            sql: `UPDATE note SET text = 'batch ' || text, ${changes} WHERE id = ?`,
            params: [n + 1],
          })),
        );
        times.batch96.push(performance.now() - start);
        start = performance.now();
        await current.tx(anna, [{ sql: `UPDATE note SET text = 'changed ' || text, ${changes}` }]);
        times.updateAll.push(performance.now() - start);
        start = performance.now();
        await current.tx(anna, [{ sql: "DELETE FROM note" }]);
        times.deleteAll.push(performance.now() - start);
        console.log(JSON.stringify({ protection, sample, updateMs: times.updateAll.at(-1), deleteMs: times.deleteAll.at(-1) }));
      } finally {
        unwrap(await client.namespaces.delete(copy.name), "unavailable");
      }
    }
    for (const [operation, durations] of Object.entries(times))
      console.log(
        JSON.stringify({
          protection,
          operation,
          samples,
          p50Ms: percentile(durations, 0.5),
          p95Ms: percentile(durations, 0.95),
          maxMs: Math.max(...durations),
        }),
      );
    await host.remove(protection ? "protected" : "plain");
  }
} finally {
  const all = unwrap(await client.namespaces.listAll(), "unavailable");
  for (const ns of all) if (ns.name.startsWith(`${prefix}_`)) await client.namespaces.delete(ns.name);
}
