// Benchmark: a large base on rsql. Usage:
//   GRIDS_PROOF_RSQL_URL=http://127.0.0.1:18794 bun experiments/grids-sqlite/bench.ts [--help]
// Builds 100k invoices (lists up to 500 lines) and 1M payments in bun:sqlite with every
// trigger active, imports the file into rsql, then times Grids operations over HTTP.
import { BunHost, type Host, RsqlHost, type Statement } from "./exec";
import { rng } from "./fixtures";
import { GridsBase } from "./grids";
import { invoicesSchema } from "./model";

if (process.argv.includes("--help")) {
  console.log("bun bench.ts  (needs GRIDS_PROOF_RSQL_URL; optional BENCH_INVOICES, BENCH_PAYMENTS)");
  process.exit(0);
}
const INVOICES = Number(process.env.BENCH_INVOICES ?? 100_000);
const PAYMENTS = Number(process.env.BENCH_PAYMENTS ?? 1_000_000);
const url = process.env.GRIDS_PROOF_RSQL_URL;
if (!url) throw new Error("GRIDS_PROOF_RSQL_URL is required");

const next = rng(20261130);
const words = [
  "Arbeitszeit",
  "Kette",
  "Bremsbelag",
  "Schlauch",
  "Reifen",
  "Lampe",
  "Kabel",
  "Speiche",
  "Lager",
  "Pedal",
  "Sattel",
  "Griff",
];
const lineCount = () => {
  const r = next();
  return r < 0.7 ? 1 + Math.floor(next() * 10) : r < 0.95 ? 11 + Math.floor(next() * 40) : r < 0.99 ? 51 + Math.floor(next() * 150) : 500;
};
const lines = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    description: `${words[Math.floor(next() * words.length)]} ${i + 1}`,
    qty: 1 + Math.floor(next() * 20_000),
    unit_price: Math.floor(next() * 5_000_000),
    vat_rate: next() < 0.8 ? 1900 : 700,
  }));
const clock = () => new Date().toISOString();
const actor = { id: "account:bench" };

// ---------- build (or reuse BENCH_FILE) ----------
let t0 = performance.now();
const bun = new BunHost();
const cached = process.env.BENCH_FILE ? Bun.file(process.env.BENCH_FILE) : null;
const reuse = cached !== null && (await cached.exists());
const base = reuse
  ? new GridsBase(await bun.importFile("bench", new Uint8Array(await cached!.arrayBuffer())), invoicesSchema, clock)
  : await GridsBase.create(bun, "bench", invoicesSchema, clock);
const store = base.store;
const enc = (v: unknown) => (typeof v === "object" && v !== null ? JSON.stringify(v) : (v as string | number | null));
const insertSql = (table: string, row: Record<string, unknown>): Statement => {
  const cols = Object.keys(row);
  return {
    sql: `INSERT INTO ${table} (${cols.join(", ")}, created_at, created_by, updated_at, updated_by) VALUES (${cols.map(() => "?").join(", ")}, (SELECT now FROM grids_context), (SELECT actor FROM grids_context), (SELECT now FROM grids_context), (SELECT actor FROM grids_context))`,
    params: cols.map((c) => enc(row[c])),
  };
};
const inv = base.table("invoice");
const stored = (row: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(row).filter(([k]) => !["paid_total", "open_total"].includes(k)));
let batch: Statement[] = [];
const flush = async () => {
  if (batch.length) await base.tx(actor, batch);
  batch = [];
};
let listRows = 0;
if (!reuse) {
  for (let c = 1; c <= 2000; c++) batch.push(insertSql("customer", { name: `Kunde ${c}` }));
  await flush();
  for (let i = 1; i <= INVOICES; i++) {
    const n = lineCount();
    listRows += n;
    const day = new Date(Date.UTC(2024, 0, 1) + Math.floor(next() * 1060) * 86400000).toISOString().slice(0, 10);
    batch.push(
      insertSql(
        "invoice",
        stored(base.computeRow(inv, { customer_id: 1 + (i % 2000), issue_date: day, kind: "invoice", lines: lines(n) })),
      ),
    );
    if (next() < 0.8)
      batch.push({
        sql: `UPDATE invoice SET vat_total = net_total * 19 / 100, gross_total = net_total + net_total * 19 / 100, pdf = 'file:bench.pdf', einvoice = 'file:bench.xml', state = 'final', number = (SELECT prefix || printf('%0' || width || 'd', next) FROM grids_sequences WHERE name = 'invoice.number'), finalised_by = (SELECT actor FROM grids_context), finalised_at = (SELECT now FROM grids_context), updated_at = (SELECT now FROM grids_context), updated_by = (SELECT actor FROM grids_context) WHERE id = ?`,
        params: [i],
      });
    if (batch.length >= 2000) await flush();
  }
  await flush();
  for (let p = 1; p <= PAYMENTS; p++) {
    batch.push(
      insertSql("payment", {
        invoice_id: 1 + Math.floor(next() * INVOICES),
        amount: 1 + Math.floor(next() * 50_000),
        paid_on: "2026-11-01",
      }),
    );
    if (batch.length >= 5000) await flush();
  }
  await flush();
  // A saved view sorted by date gets an index on its sort key.
  await store.transaction([{ sql: "CREATE INDEX grids_invoice_view_date ON invoice (issue_date, id)" }]);
}
const file = await store.exportFile();
if (process.env.BENCH_FILE && !reuse) await Bun.write(process.env.BENCH_FILE, file);
console.log(
  JSON.stringify({
    build_s: Math.round((performance.now() - t0) / 1000),
    invoices: INVOICES,
    listRows,
    payments: PAYMENTS,
    fileMB: Math.round(file.byteLength / 1e6),
  }),
);

// ---------- import into rsql ----------
t0 = performance.now();
const rsql = new RsqlHost(url, process.env.GRIDS_PROOF_RSQL_TOKEN ?? "proof-token", `bench${process.pid}`);
const remoteStore = await rsql.importFile("big", file);
console.log(JSON.stringify({ import_s: Math.round((performance.now() - t0) / 1000) }));

// ---------- measure ----------
async function measure(host: string, g: GridsBase) {
  const out: Record<string, { n: number; p50: number; p95: number }> = {};
  const time = async (name: string, n: number, fn: (i: number) => Promise<unknown>) => {
    const ms: number[] = [];
    for (let i = 0; i < n; i++) {
      const s = performance.now();
      await fn(i);
      ms.push(performance.now() - s);
    }
    ms.sort((a, b) => a - b);
    const at = (p: number) => Math.round(ms[Math.min(ms.length - 1, Math.floor(p * ms.length))]! * 10) / 10;
    out[name] = { n, p50: at(0.5), p95: at(0.95) };
  };
  const customer = 1;
  const small: number[] = [];
  const large: number[] = [];
  await time("create_10_lines", 200, async () =>
    small.push(await g.insert(actor, "invoice", { customer_id: customer, issue_date: "2026-11-30", kind: "invoice", lines: lines(10) })),
  );
  await time("create_500_lines", 40, async () =>
    large.push(await g.insert(actor, "invoice", { customer_id: customer, issue_date: "2026-11-30", kind: "invoice", lines: lines(500) })),
  );
  const editLines = async (id: number) => {
    const cur = (await g.get("invoice", id))!;
    const ls = (cur.lines as { qty: number }[]).map((l, k) => (k === 0 ? { ...l, qty: l.qty + 1 } : l));
    await g.update(actor, "invoice", id, { lines: ls });
  };
  await time("edit_10_lines", 200, (i) => editLines(small[i]!));
  await time("edit_500_lines", 40, (i) => editLines(large[i]!));
  await time("finalise", 200, (i) =>
    g
      .finalise(actor, "invoice", small[i]!, { vat_total: 0, gross_total: 0, pdf: "file:bench.pdf", einvoice: "file:bench.xml" })
      .catch(() => undefined),
  );
  await time("payment_write_updates_sum", 200, () =>
    g.insert(actor, "payment", {
      invoice_id: 1 + Math.floor(next() * INVOICES),
      amount: 1 + Math.floor(next() * 50_000),
      paid_on: "2026-11-30",
    }),
  );
  await time("read_record_with_sums", 200, () => g.get("invoice", 1 + Math.floor(next() * INVOICES)));
  await time("recount_sum_over_reference", 200, () =>
    g.store.query("SELECT coalesce(sum(amount), 0) AS s FROM payment WHERE invoice_id = ?", [1 + Math.floor(next() * INVOICES)]),
  );
  const sel = g.selectSql("invoice");
  await time("table_page_100_with_sums", 100, () =>
    g.store.query(
      `SELECT id, number, customer_id, issue_date, state, net_total, vat_total, gross_total, paid_total, open_total FROM (${sel}) ORDER BY issue_date DESC, id DESC LIMIT 100 OFFSET ?`,
      [Math.floor(next() * 20) * 100],
    ),
  );
  await time("table_totals_100k", 20, () =>
    g.store.query(
      "SELECT r.state, count(*) AS n, sum(r.gross_total) AS gross, sum(r.gross_total - s.paid_total) AS open FROM invoice r JOIN grids_sums_invoice s ON s.id = r.id GROUP BY r.state",
    ),
  );
  console.log(JSON.stringify({ host, results: out }));
}

await measure("rsql", new GridsBase(remoteStore, invoicesSchema, clock));
await measure("bun:sqlite", base);
