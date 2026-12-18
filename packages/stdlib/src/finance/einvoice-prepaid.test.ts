import { expect, test } from "bun:test";
import { invoice as sample } from "../../examples/einvoice";
import { unwrap } from "../result";
import { einvoice, type Invoice } from "./index";
import { validateInvoiceXml } from "./validate";

const format = "zugferd-2.5-en16931";
const inputLines = [{ ...sample.lines[0]!, quantity: "1", unitPrice: "84.03", taxRate: "19" }];
const cases = [
  { name: "fully paid", prepaidAmount: "100.00", dueAmount: "0.00" },
  { name: "partly paid", prepaidAmount: "40.00", dueAmount: "60.00" },
  { name: "fully paid with negative rounding", prepaidAmount: "99.99", roundingAmount: "-0.01", dueAmount: "0.00" },
  { name: "fully paid with positive rounding", prepaidAmount: "100.01", roundingAmount: "0.01", dueAmount: "0.00" },
  { name: "partly paid with rounding", prepaidAmount: "40.00", roundingAmount: "-0.01", dueAmount: "59.99" },
];

for (const kind of ["invoice", "creditNote", "selfBilling", "selfBillingCreditNote"] as const) {
  for (const c of cases) {
    test(`${kind}: ${c.name} follows BR-CO-16, XSD and both readers`, async () => {
      const plain = unwrap(einvoice.calculate(inputLines));
      const { lines, ...totals } = unwrap(
        einvoice.calculate(inputLines, {
          prepaidAmount: c.prepaidAmount,
          roundingAmount: c.roundingAmount,
        }),
      );
      expect(totals).toMatchObject({
        netAmount: "84.03",
        taxAmount: "15.97",
        grossAmount: "100.00",
        prepaidAmount: c.prepaidAmount,
        dueAmount: c.dueAmount,
      });
      expect(totals.taxGroups).toEqual(plain.taxGroups);
      const invoice: Invoice = {
        ...sample,
        kind,
        lines,
        totals,
        payment: undefined,
        dueDate: c.dueAmount === "0.00" ? undefined : sample.dueDate,
        precedingInvoice: { number: "ORIGINAL", invoiceDate: "2026-08-01" },
      };
      expect(einvoice.validate(invoice).ok).toBe(true);
      const xml = unwrap(einvoice.serialize(invoice, { format })).xml;
      expect(xml).toContain(
        `<ram:TotalPrepaidAmount>${c.prepaidAmount}</ram:TotalPrepaidAmount><ram:DuePayableAmount>${c.dueAmount}</ram:DuePayableAmount>`,
      );
      expect(xml).not.toContain("SpecifiedTradeSettlementPaymentMeans");
      if (c.dueAmount === "0.00") expect(xml).not.toContain("SpecifiedTradePaymentTerms");
      expect(await validateInvoiceXml(xml, { format })).toEqual({ ok: true, data: undefined });
      const parsed = unwrap(einvoice.parseXml(xml)).invoice;
      expect(parsed).toMatchObject({ kind, totals });
      expect(parsed.payment).toBeUndefined();
      expect(parsed.dueDate).toBe(invoice.dueDate);
      expect(einvoice.validate(parsed).ok).toBe(true);
      expect(unwrap(einvoice.serialize(parsed, { format })).xml).toBe(xml);
      const incoming = unwrap(einvoice.parseXml(xml, { mode: "incoming" })).invoice;
      expect(incoming.totals).toMatchObject({ prepaidAmount: c.prepaidAmount, dueAmount: c.dueAmount });
    });
  }
}

test("omitted and zero prepayment preserve existing XML and calculated shape", () => {
  const plain = unwrap(einvoice.calculate(inputLines));
  expect(plain).not.toHaveProperty("prepaidAmount");
  const { lines, ...totals } = unwrap(einvoice.calculate(inputLines, { prepaidAmount: "0.00" }));
  expect(totals.prepaidAmount).toBe("0.00");
  expect(totals.dueAmount).toBe(plain.grossAmount);
  const original = unwrap(einvoice.serialize({ ...sample, lines: inputLines }, { format })).xml;
  const xml = unwrap(einvoice.serialize({ ...sample, lines, totals }, { format })).xml;
  expect(xml).toBe(original);
  expect(xml).not.toContain("TotalPrepaidAmount");
  const explicitZero = xml.replace("<ram:DuePayableAmount>", "<ram:TotalPrepaidAmount>0.00</ram:TotalPrepaidAmount><ram:DuePayableAmount>");
  expect(unwrap(einvoice.parseXml(explicitZero)).invoice.totals?.prepaidAmount).toBe("0.00");
});

test("prepayment rejects malformed values and amounts above gross plus rounding", () => {
  const { lines, ...totals } = unwrap(einvoice.calculate(inputLines));
  for (const prepaidAmount of [
    "-0.01",
    "-0.00",
    "+1.00",
    "01.00",
    "1",
    "1.0",
    "0.001",
    "1e2",
    "NaN",
    " 1.00",
    "9".repeat(408) + ".00",
    "100.01",
  ]) {
    expect(einvoice.calculate(inputLines, { prepaidAmount }).ok).toBe(false);
    const input = { ...sample, lines, totals: { ...totals, prepaidAmount } };
    expect(einvoice.validate(input).ok).toBe(false);
    expect(einvoice.serialize(input, { format }).ok).toBe(false);
  }
  // @ts-expect-error runtime input must reject numbers too
  expect(einvoice.calculate(inputLines, { prepaidAmount: 1 }).ok).toBe(false);
  const overpaid = einvoice.validate({
    ...sample,
    lines,
    totals: { ...totals, roundingAmount: "-0.01", prepaidAmount: "100.00" },
  });
  expect(overpaid.ok).toBe(false);
  if (!overpaid.ok) expect(overpaid.error.issues[0]?.path).toEqual(["totals", "prepaidAmount"]);
});

test("validation and generation reject BR-CO-16 violations without changing parsed amounts", () => {
  const { lines, ...totals } = unwrap(einvoice.calculate(inputLines, { prepaidAmount: "40.00" }));
  const invoice = { ...sample, lines, totals };
  for (const bad of [
    { ...totals, dueAmount: "100.00" },
    { ...totals, prepaidAmount: "41.00" },
    { ...totals, prepaidAmount: undefined },
    { ...totals, grossAmount: "99.99" },
    { ...totals, taxAmount: "15.96" },
  ]) {
    expect(einvoice.validate({ ...invoice, totals: bad }).ok).toBe(false);
    expect(einvoice.serialize({ ...invoice, totals: bad }, { format }).ok).toBe(false);
  }
  const xml = unwrap(einvoice.serialize(invoice, { format })).xml;
  const inconsistent = xml.replace("<ram:DuePayableAmount>60.00", "<ram:DuePayableAmount>100.00");
  for (const parsed of [
    unwrap(einvoice.parseXml(inconsistent)).invoice,
    unwrap(einvoice.parseXml(inconsistent, { mode: "incoming" })).invoice,
  ])
    expect(parsed.totals).toMatchObject({ prepaidAmount: "40.00", dueAmount: "100.00" });
  expect(einvoice.validate(unwrap(einvoice.parseXml(inconsistent)).invoice).ok).toBe(false);
  const element = "<ram:TotalPrepaidAmount>40.00</ram:TotalPrepaidAmount>";
  for (const invalid of [
    xml.replace(element, element + element),
    xml.replace("<ram:TotalPrepaidAmount>", '<ram:TotalPrepaidAmount currencyID="USD">'),
  ])
    expect(einvoice.parseXml(invalid).ok).toBe(false);
});

test("a missing due date is allowed only for a calculated zero amount due", () => {
  expect(einvoice.validate({ ...sample, lines: inputLines, dueDate: undefined }).ok).toBe(false);
  const { lines, ...totals } = unwrap(einvoice.calculate(inputLines, { prepaidAmount: "100.00" }));
  expect(einvoice.serialize({ ...sample, lines, totals, dueDate: undefined, payment: undefined }, { format }).ok).toBe(true);
  expect(einvoice.validate({ ...sample, lines, totals, dueDate: "2026-01-01" }).ok).toBe(false);
});
