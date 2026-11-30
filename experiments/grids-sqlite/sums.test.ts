import { describe, expect, test } from "bun:test";
import { GridsDbError, hosts } from "./exec";
import { anna, ben, frozenClock, rng, sampleLines } from "./fixtures";
import { GridsBase, verify } from "./grids";
import { invoicesSchema } from "./model";

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    if (e instanceof GridsDbError) return e.code;
    throw e;
  }
};
const STAMP = "(SELECT now FROM grids_context)";

for (const host of hosts()) {
  describe(`stored sums and compiled formulas on ${host.kind}`, () => {
    let n = 0;
    const fresh = async () => {
      const base = await GridsBase.create(host, `sum${n++}`, invoicesSchema, frozenClock());
      const customer = await base.insert(anna, "customer", { name: "Kundin" });
      const invoices: number[] = [];
      for (let i = 0; i < 4; i++)
        invoices.push(
          await base.insert(anna, "invoice", { customer_id: customer, issue_date: "2026-11-29", kind: "invoice", lines: sampleLines }),
        );
      return { base, invoices };
    };

    test("Summe über Verweis follows every child write by its delta, also raw SQL, and never touches a finalised parent", async () => {
      const { base, invoices } = await fresh();
      await base.finalise(ben, "invoice", invoices[0]!, { pdf: "file:rechnung.pdf", einvoice: "file:rechnung.xml" });
      const before = await base.store.query("SELECT * FROM invoice WHERE id = ?", [invoices[0]!]);
      const next = rng(7);
      const pick = () => invoices[Math.floor(next() * invoices.length)]!;
      const payments: number[] = [];
      for (let i = 0; i < 120; i++) {
        const r = next();
        if (r < 0.45 || payments.length < 3) {
          payments.push(
            await base.insert(anna, "payment", { invoice_id: pick(), amount: 1 + Math.floor(next() * 30000), paid_on: "2026-11-30" }),
          );
        } else if (r < 0.65) {
          const id = payments[Math.floor(next() * payments.length)]!;
          await base.update(anna, "payment", id, { amount: -500 + Math.floor(next() * 20000) || 1 });
        } else if (r < 0.8) {
          // Move a payment to another invoice with raw SQL: both sides adjust.
          const id = payments[Math.floor(next() * payments.length)]!;
          await base.tx(anna, [
            {
              sql: `UPDATE payment SET invoice_id = ?, updated_at = ${STAMP}, updated_by = 'account:anna' WHERE id = ?`,
              params: [pick(), id],
            },
          ]);
        } else {
          const id = payments.splice(Math.floor(next() * payments.length), 1)[0]!;
          await base.delete(anna, "payment", id);
        }
      }
      // Consistency: stored sums equal a fresh recount for every invoice.
      await verify(base);
      for (const id of invoices) {
        const inv = (await base.get("invoice", id))!;
        const [row] = (await base.store.query("SELECT coalesce(sum(amount), 0) AS s FROM payment WHERE invoice_id = ?", [id])) as {
          s: number;
        }[];
        const s = row!.s;
        expect(inv.paid_total).toBe(s);
        expect(inv.open_total).toBe((inv.gross_total as number) - s);
      }
      // The finalised invoice row is byte-for-byte unchanged: the sum lives beside it.
      expect(await base.store.query("SELECT * FROM invoice WHERE id = ?", [invoices[0]!])).toEqual(before);
      // A forged side row is caught by the consistency check.
      await base.store.transaction([
        { sql: "UPDATE grids_sums_invoice SET paid_total = paid_total + 1 WHERE id = ?", params: [invoices[1]!] },
      ]);
      expect(await code(verify(base))).toBe("sum");
    }, 60_000);

    test("formulas compiled to integer SQL refuse wrong, overflowing or ungrouped values on every write path", async () => {
      const { base, invoices } = await fresh();
      const id = invoices[1]!;
      const raw = (sql: string) =>
        code(base.tx(anna, [{ sql: `${sql}, updated_at = ${STAMP}, updated_by = 'account:anna' WHERE id = ${id}` }]));
      // A list row whose net is not round(qty × price) — even when every sum matches it.
      const lines = JSON.stringify([{ description: "x", qty: 1000, unit_price: 10000, vat_rate: 1900, net: 101 }]);
      const groups = JSON.stringify([{ vat_rate: 1900, basis: 101, vat: 19 }]);
      expect(
        await raw(`UPDATE invoice SET lines = '${lines}', vat_groups = '${groups}', net_total = 101, vat_total = 19, gross_total = 120`),
      ).toBe("list_lines");
      // Same-row formula: Brutto = Netto + USt is a CHECK.
      expect(await raw("UPDATE invoice SET gross_total = gross_total + 1")).toBe("check");
      // The VAT groups must be exactly the groups of the lines.
      expect(
        await raw(`UPDATE invoice SET vat_groups = json_remove(vat_groups, '$[0]'), vat_total = 4011, gross_total = net_total + 4011`),
      ).toBe("grouped");
      // int64 overflow in SQLite turns into REAL; the guard refuses the write instead of storing a wrong number.
      const huge = JSON.stringify([{ description: "x", qty: 9_000_000_000_000, unit_price: 9_000_000_000_000, vat_rate: 1900, net: 0 }]);
      const zero = JSON.stringify([{ vat_rate: 1900, basis: 0, vat: 0 }]);
      expect(await raw(`UPDATE invoice SET lines = '${huge}', vat_groups = '${zero}', net_total = 0, vat_total = 0, gross_total = 0`)).toBe(
        "list_lines",
      );
      // The correct values pass.
      const ok = JSON.stringify([{ description: "x", qty: 2500, unit_price: 840336, vat_rate: 1900, net: 21008 }]);
      const okGroups = JSON.stringify([{ vat_rate: 1900, basis: 21008, vat: 3992 }]);
      expect(
        await raw(
          `UPDATE invoice SET lines = '${ok}', vat_groups = '${okGroups}', net_total = 21008, vat_total = 3992, gross_total = 25000`,
        ),
      ).toBe("ok");
    });
  });
}
