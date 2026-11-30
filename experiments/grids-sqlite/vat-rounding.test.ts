// Option A (VAT per line, then summed) vs. option B (VAT per rate on the summed
// net, EN 16931 BR-CO-17) against the real @k2b/stdlib e-invoice functions.
import { expect, test } from "bun:test";
import { einvoice, type Invoice } from "@k2b/stdlib/finance";
import { validateInvoiceXml } from "@k2b/stdlib/finance/validate";
import { dec, rng } from "./fixtures";

const format = "zugferd-2.5-en16931" as const;
type L = { qty: number; price: number; rate: number }; // qty scale 3, price scale 4, rate scale 2
const base: Omit<Invoice, "lines"> = {
  kind: "invoice",
  number: "RE-2026-00001",
  invoiceDate: "2026-11-30",
  dueDate: "2026-12-14",
  currency: "EUR",
  seller: {
    name: "Werkstatt GmbH",
    vatId: "DE123456789",
    address: { line1: "Lindenstraße 4", city: "Ulm", postalCode: "89073", countryCode: "DE" },
  },
  buyer: { name: "Mia Lindqvist", vatId: "", address: { line1: "Am Markt 2", city: "Berlin", postalCode: "10115", countryCode: "DE" } },
  buyerReference: "PO-77",
  payment: { iban: "DE89370400440532013000", accountName: "Werkstatt GmbH" },
};
const toLines = (ls: L[]) =>
  ls.map((l, i) => ({
    id: String(i + 1),
    name: `Pos ${i + 1}`,
    quantity: dec(l.qty, 3),
    unitPrice: dec(l.price, 4),
    unitCode: "C62" as const,
    taxRate: dec(l.rate, 2),
  }));
const half = (n: bigint, d: bigint) => (n >= 0n ? (2n * n + d) / (2n * d) : -((-2n * n + d) / (2n * d)));

/** Option A: net per line, VAT per line, everything summed. Cents as bigint. */
function optionA(ls: L[]) {
  const groups = new Map<number, { net: bigint; vat: bigint }>();
  for (const l of ls) {
    const net = half(BigInt(l.qty) * BigInt(l.price), 100_000n);
    const vat = half(net * BigInt(l.rate), 10_000n);
    const g = groups.get(l.rate) ?? { net: 0n, vat: 0n };
    groups.set(l.rate, { net: g.net + net, vat: g.vat + vat });
  }
  const net = [...groups.values()].reduce((s, g) => s + g.net, 0n);
  const vat = [...groups.values()].reduce((s, g) => s + g.vat, 0n);
  return { net, vat, groups };
}

/** Build the invoice with option A's numbers declared, and ask stdlib whether it accepts them. */
function declareA(ls: L[]) {
  const calc = einvoice.calculate(toLines(ls));
  if (!calc.ok) throw new Error(calc.error.message);
  const a = optionA(ls);
  const totals = {
    ...calc.data,
    taxAmount: dec(Number(a.vat), 2),
    grossAmount: dec(Number(a.net + a.vat), 2),
    dueAmount: dec(Number(a.net + a.vat), 2),
    taxGroups: calc.data.taxGroups.map((g) => ({
      ...g,
      taxAmount: dec(Number(a.groups.get(Math.round(Number(g.taxRate) * 100))!.vat), 2),
    })),
  };
  const { lines, ...rest } = totals;
  const invoice: Invoice = { ...base, lines, totals: rest };
  return { invoice, a, b: calc.data };
}

test("3 × 0,3333 € at 19 %: A and B agree, both valid", async () => {
  const { invoice, a, b } = declareA([{ qty: 3000, price: 3333, rate: 1900 }]);
  expect(dec(Number(a.vat), 2)).toBe(b.taxAmount); // 0,19 €
  expect(einvoice.validate(invoice).ok).toBe(true);
  const xml = einvoice.serialize(invoice, { format });
  expect(xml.ok).toBe(true);
  if (xml.ok) expect((await validateInvoiceXml(xml.data.xml, { format })).ok).toBe(true);
});

test("10 lines of 0,03 € at 19 %: A gives 0,10 € VAT, B gives 0,06 €; stdlib rejects A (BR-CO-17)", () => {
  const ls = Array.from({ length: 10 }, () => ({ qty: 1000, price: 300, rate: 1900 }));
  const { invoice, a, b } = declareA(ls);
  expect([dec(Number(a.vat), 2), b.taxAmount]).toEqual(["0.10", "0.06"]);
  const v = einvoice.validate(invoice);
  expect(v.ok).toBe(false);
  if (!v.ok) expect(v.error.issues.map((i) => i.path.join("."))).toContain("totals.taxAmount");
  expect(einvoice.serialize(invoice, { format }).ok).toBe(false);
});

test("many small lines at 7 % and 19 %: A drifts by more than 1 € from B", () => {
  const ls = Array.from({ length: 400 }, (_, i) => (i % 2 ? { qty: 1000, price: 800, rate: 700 } : { qty: 1000, price: 300, rate: 1900 })); // 0,08 € at 7 %, 0,03 € at 19 %
  const { invoice, a, b } = declareA(ls);
  const diff = Number(a.vat) - Math.round(Number(b.taxAmount) * 100);
  expect(Math.abs(diff)).toBeGreaterThan(100);
  expect(einvoice.validate(invoice).ok).toBe(false);
});

test("the XSD check alone does not catch A: a hand-edited XML with A's amounts passes validateInvoiceXml", async () => {
  const ls = Array.from({ length: 10 }, () => ({ qty: 1000, price: 300, rate: 1900 }));
  const calc = einvoice.calculate(toLines(ls));
  if (!calc.ok) throw new Error();
  const { lines, ...totals } = calc.data;
  const good = einvoice.serialize({ ...base, lines, totals }, { format });
  if (!good.ok) throw new Error(good.error.message);
  const edited = good.data.xml.replaceAll(">0.06<", ">0.10<").replace(">3.06<", ">3.10<").replace(">3.06<", ">3.10<");
  expect(edited).not.toBe(good.data.xml);
  expect((await validateInvoiceXml(edited, { format })).ok).toBe(true); // XSD only, no Schematron
  const parsed = einvoice.parseXml(edited);
  if (!parsed.ok) throw new Error(parsed.error.message);
  expect(einvoice.validate(parsed.data.invoice).ok).toBe(false); // stdlib's own totals check catches it
});

test("random invoices: B is always accepted, A is rejected whenever it differs", () => {
  const next = rng(42);
  let differs = 0;
  for (let run = 0; run < 500; run++) {
    const ls = Array.from({ length: 1 + Math.floor(next() * 40) }, () => ({
      qty: 1 + Math.floor(next() * 20_000),
      price: Math.floor(next() * 200_000),
      rate: next() < 0.7 ? 1900 : 700,
    }));
    const { invoice, a, b } = declareA(ls);
    const { totals: _drop, ...plain } = invoice;
    const { lines: bl, ...bTotals } = b;
    expect(einvoice.validate({ ...plain, lines: bl, totals: bTotals }).ok).toBe(true); // B
    if (dec(Number(a.vat), 2) !== b.taxAmount) {
      differs++;
      expect(einvoice.validate(invoice).ok).toBe(false); // A
    }
  }
  expect(differs).toBeGreaterThan(100);
  console.log(`option A differs from B in ${differs} of 500 random invoices`);
});
