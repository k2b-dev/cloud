import { describe, expect, test } from "bun:test";
import { moneyDivide, moneyFromMinor, type MoneyRounding } from "@k2b/stdlib";
import { hosts } from "./exec";
import { anna, ben, dec, frozenClock, type Line, rng, stdlibTotals } from "./fixtures";
import { roundTo } from "./formula";
import { GridsBase } from "./grids";
import { invoicesSchema } from "./model";

const SEED = 20261129;

function randomLines(next: () => number): Line[] {
  const pick = <T>(xs: T[]) => xs[Math.floor(next() * xs.length)]!;
  return Array.from({ length: 1 + Math.floor(next() * 25) }, (_, i) => ({
    description: `Pos ${i + 1}`,
    // 0.001 … 999.999 units, biased to small and to values that hit .5 boundaries
    qty: pick([1 + Math.floor(next() * 999_999), 1 + Math.floor(next() * 9_999), pick([500, 1500, 2500, 125, 333])]),
    // 0.0000 … 99 999.9999 €, with sub-cent prices
    unit_price: pick([Math.floor(next() * 1_000_000_000), Math.floor(next() * 100_000), pick([5, 50, 4999, 3333, 840336])]),
    vat_rate: pick([700, 1900, 2000]),
  }));
}

for (const host of hosts()) {
  const runs = host.kind === "rsql" ? 60 : 400;
  describe(`property on ${host.kind}`, () => {
    test(`sum of rounded lines equals the stored total, and totals equal @k2b/stdlib (${runs} random invoices)`, async () => {
      const next = rng(SEED);
      const base = await GridsBase.create(host, "prop", invoicesSchema, frozenClock());
      const customer = await base.insert(anna, "customer", { name: "Prop" });
      for (let run = 0; run < runs; run++) {
        const lines = randomLines(next);
        const id = await base.insert(anna, "invoice", { customer_id: customer, issue_date: "2026-11-29", kind: "invoice", lines });
        // The base recomputes the sum of the stored, rounded line nets with SQL integers.
        const [db] = await base.store.query(
          `SELECT net_total, vat_total, gross_total, (SELECT sum(json_extract(j.value, '$.net')) FROM json_each(lines) j) AS line_sum, (SELECT sum(json_extract(j.value, '$.vat')) FROM json_each(vat_groups) j) AS vat_sum FROM invoice WHERE id = ?`,
          [id],
        );
        expect(db!.net_total).toBe(db!.line_sum);
        expect(db!.vat_total).toBe(db!.vat_sum);
        expect(db!.gross_total).toBe((db!.net_total as number) + (db!.vat_total as number));
        const oracle = stdlibTotals(lines);
        const stored = (await base.get("invoice", id))!;
        expect((stored.lines as { net: number }[]).map((l) => dec(l.net, 2))).toEqual(oracle.lines.map((l) => l.netAmount));
        expect([dec(db!.net_total as number, 2), dec(db!.vat_total as number, 2), dec(db!.gross_total as number, 2)]).toEqual([
          oracle.netAmount,
          oracle.taxAmount,
          oracle.grossAmount,
        ]);
        // Every tenth invoice is issued and reversed: the reversal negates it exactly.
        if (run % 10 === 0) {
          await base.finalise(ben, "invoice", id, { pdf: "file:rechnung.pdf", einvoice: "file:rechnung.xml" });
          const r = await base.reverse(anna, "invoice", id, { issue_date: "2026-11-30", kind: "reversal" });
          const rev = (await base.get("invoice", r))!;
          expect([rev.net_total, rev.vat_total, rev.gross_total]).toEqual([
            -(db!.net_total as number),
            -(db!.vat_total as number),
            -(db!.gross_total as number),
          ]);
        }
      }
    }, 120_000);
  });
}

test("rounding modes match @k2b/stdlib money on random quotients", () => {
  const next = rng(SEED + 1);
  for (let i = 0; i < 5000; i++) {
    const amount = Math.floor(next() * 2_000_000) - 1_000_000;
    const divisor = 1 + Math.floor(next() * 997);
    for (const rounding of ["half-up", "half-even", "toward-zero"] as MoneyRounding[]) {
      const expected = moneyDivide(moneyFromMinor(amount, "EUR"), String(divisor), { rounding }).amount;
      expect(roundTo({ n: BigInt(amount), d: BigInt(divisor) * 100n }, 2, rounding)).toBe(expected);
    }
  }
});
