/** Measure the combined parent and file-based rebuild subprocess RSS on Linux. */
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { bootstrap } from "../src/engine/ddl";
import type { BaseSchema } from "../src/engine/model";
import { rebuildTransferFile } from "../src/v2/transfer-rebuild";
import { withTransferFiles } from "../src/v2/transfer-scratch";

const DEFAULT_BYTES = 1024 ** 3; // grids.base_bytes default; use --bytes for a smaller diagnostic run.
const schema: BaseSchema = {
  version: 1,
  tables: [{ name: "entry", label: "Entries", fields: [{ name: "body", type: "text" }], rules: {} }],
};
const [mode, path, rawBytes] = process.argv.slice(2);
if (mode === "--help") {
  console.log(
    "Usage: bun apps/cloud/services/grids/scripts/transfer-memory.ts [--bytes N]\nMeasures a near-quota SQLite rebuild in a fresh Bun process. Default: 1 GiB. No services required.",
  );
} else if (mode === "--seed" && path && rawBytes) {
  const budget = Number(rawBytes);
  const source = new Database(path, { create: true });
  try {
    // Missing generated triggers are safe: import recreates them after copying fixed table data.
    for (const statement of bootstrap(schema)) {
      if (!statement.sql.startsWith("CREATE TRIGGER")) source.run(statement.sql, statement.params ?? []);
    }
    const insert = source.query("INSERT INTO entry(created_at,created_by,updated_at,updated_by,body) VALUES(?,?,?,?,?)");
    const payload = "x".repeat(60 * 1024);
    const stamp = "2026-11-29T12:00:00.000Z";
    const used = () => {
      const row = source.query<{ page_count: number }, []>("PRAGMA page_count").get();
      const page = source.query<{ page_size: number }, []>("PRAGMA page_size").get();
      if (!row || !page) throw new Error("Missing SQLite size");
      return row.page_count * page.page_size;
    };
    const seed = source.transaction(() => {
      // Leave space for the next row; fixture exceeds 99% of the requested budget.
      while (used() + 128 * 1024 < budget) insert.run(stamp, "account:fixture", stamp, "account:fixture", payload);
    });
    seed();
  } finally {
    source.close();
  }
} else if (mode === "--measure" && path && rawBytes) {
  process.env.APP_DIR = resolve(import.meta.dir, "..");
  const budget = Number(rawBytes);
  const baseline = process.memoryUsage.rss();
  let peak = baseline;
  let ticks = 0;
  const combinedRss = () => {
    let bytes = process.memoryUsage.rss();
    const children = readFileSync(`/proc/${process.pid}/task/${process.pid}/children`, "utf8").trim();
    for (const pid of children.split(/\s+/).filter((value) => /^[0-9]+$/.test(value))) {
      try {
        const status = readFileSync(`/proc/${pid}/status`, "utf8");
        bytes += Number(/^VmRSS:\s+(\d+) kB$/m.exec(status)?.[1] ?? 0) * 1024;
      } catch (error) {
        // A killed or completed child can disappear between the two /proc reads.
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      }
    }
    return bytes;
  };
  // runtime-timer: Benchmark owns and clears the process sampler in finally.
  const timer = setInterval(() => {
    peak = Math.max(peak, combinedRss());
    ticks++;
  }, 10);
  const started = performance.now();
  try {
    await withTransferFiles(async ({ output }) => {
      const inputBytes = Bun.file(path).size;
      await rebuildTransferFile(path, output, budget, new AbortController().signal);
      peak = Math.max(peak, process.memoryUsage.rss());
      console.log(
        JSON.stringify({
          bun: Bun.version,
          budget,
          inputBytes,
          outputBytes: Bun.file(output).size,
          baselineRss: baseline,
          sampledPeakRss: peak,
          memoryScope: "parent-and-rebuild-subprocess",
          parentKernelPeakRss: process.resourceUsage().maxRSS * 1024,
          durationMs: Math.round(performance.now() - started),
          mainThreadTicks: ticks,
        }),
      );
    });
  } finally {
    clearInterval(timer);
  }
} else {
  if (mode && mode !== "--bytes") throw new Error("Use --help for usage.");
  const budget = mode === "--bytes" ? Number(path) : DEFAULT_BYTES;
  if (!Number.isSafeInteger(budget) || budget < 1024 ** 2) throw new Error("--bytes needs a whole number of at least 1 MiB.");
  const fixture = join(tmpdir(), `grids-transfer-memory-${process.pid}.sqlite`);
  try {
    for (const phase of ["--seed", "--measure"]) {
      const child = Bun.spawn([process.execPath, import.meta.path, phase, fixture, String(budget)], {
        stdout: "inherit",
        stderr: "inherit",
      });
      const status = await child.exited;
      if (status !== 0) throw new Error(`Memory benchmark ${phase} exited ${status}`);
    }
  } finally {
    await unlink(fixture).catch(() => undefined);
  }
}
