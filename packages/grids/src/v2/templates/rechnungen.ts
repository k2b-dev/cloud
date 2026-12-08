import { invoiceReadme, invoiceSource } from "./invoice-source";
import type { BaseTemplate } from "./model";
import { invoiceTexts, templateSummaries } from "./summaries";

/** Exact line totals, payments, reversal and an inactive invoice preparation/VAT Code project. */
export function invoicesTemplate(locale: string): BaseTemplate {
  const t = invoiceTexts(locale);
  return {
    id: "rechnungen",
    code: { entry: "code.ts", files: { "code.ts": invoiceSource(locale), "README.md": invoiceReadme(locale) } },
    sign: templateSummaries(locale)[0]!.sign,
    schema: {
      version: 1,
      tables: [
        {
          name: "kunden",
          label: t.customers,
          record: t.customer,
          fields: [
            { name: "name", label: t.name, type: "text", maxLength: 200, required: true },
            { name: "e_mail", label: t.email, type: "text", maxLength: 320 },
          ],
          rules: { search: ["name", "e_mail"] },
        },
        {
          name: "rechnungen",
          label: t.invoices,
          record: t.invoice,
          fields: [
            { name: "nr", label: t.number, type: "sequence", prefix: "RE-", width: 5 },
            { name: "kunde", label: t.customer, type: "reference", table: "kunden", required: true },
            { name: "datum", label: t.date, type: "date", required: true },
            { name: "leistungsdatum", label: t.serviceDate, type: "date" },
            { name: "faellig", label: t.dueDate, type: "date" },
            { name: "bestellnummer", label: t.order, type: "text", maxLength: 100 },
            { name: "zustaendig", label: t.assignees, type: "person", multiple: true },
            {
              name: "positionen",
              label: t.lines,
              type: "list",
              maxItems: 500,
              search: ["bezeichnung"],
              fields: [
                { name: "bezeichnung", label: t.description, type: "text", required: true, maxLength: 500 },
                { name: "menge", label: t.quantity, type: "decimal", scale: 3, required: true },
                { name: "einzelpreis", label: t.price, type: "money", currency: "EUR", scale: 4, required: true },
                { name: "ust_satz", label: t.vatRate, type: "decimal", scale: 2, unit: "%", required: true },
                {
                  name: "netto",
                  label: t.net,
                  type: "money",
                  currency: "EUR",
                  rounding: "half-up",
                  formula: { op: "mul", args: [{ ref: "menge" }, { ref: "einzelpreis" }] },
                },
              ],
            },
            { name: "netto", label: t.net, type: "sum", list: "positionen", of: "netto", currency: "EUR" },
            { name: "ust", label: t.vat, type: "money", currency: "EUR" },
            { name: "brutto", label: t.gross, type: "money", currency: "EUR" },
            { name: "bezahlt", label: t.paid, type: "refsum", table: "zahlungen", ref: "rechnung", of: "betrag", currency: "EUR" },
            {
              name: "offen",
              label: t.open,
              type: "money",
              currency: "EUR",
              formula: { op: "sub", args: [{ ref: "brutto" }, { ref: "bezahlt" }] },
            },
            { name: "pdf", label: "PDF", type: "file" },
            { name: "e_rechnung", label: t.einvoice, type: "file" },
            { name: "reverses_id", label: t.reverses, type: "reference", table: "rechnungen" },
          ],
          rules: {
            finalise: { sequenceField: "nr", requires: ["ust", "brutto"] },
            reversal: { negate: ["ust", "brutto"], invert: { list: "positionen", column: "menge" } },
            checks: [
              {
                name: "brutto",
                when: {
                  op: "or",
                  args: [{ op: "draft" }, { op: "eq", args: [{ ref: "brutto" }, { op: "add", args: [{ ref: "netto" }, { ref: "ust" }] }] }],
                },
                message: t.totalsRule,
              },
              {
                name: "faellig",
                when: {
                  op: "or",
                  args: [
                    { op: "empty", ref: "faellig" },
                    { op: "gte", args: [{ ref: "faellig" }, { ref: "datum" }] },
                  ],
                },
                message: t.datesRule,
              },
            ],
            search: ["bestellnummer"],
          },
        },
        {
          name: "mahnstatus",
          label: t.dunningStatus,
          record: t.dunningStatus,
          fields: [
            { name: "rechnung", label: t.invoice, type: "reference", table: "rechnungen", required: true },
            {
              name: "stufe",
              label: t.dunningLevel,
              type: "select",
              options: [t.noReminder, t.reminder, t.firstReminder, t.secondReminder],
              required: true,
            },
            { name: "naechster_schritt", label: t.nextAction, type: "text", maxLength: 200 },
          ],
          rules: { unique: [{ name: "rechnung", fields: ["rechnung"], message: t.oneDunningStatus }] },
        },
        {
          name: "zahlungen",
          label: t.payments,
          record: t.payment,
          fields: [
            { name: "rechnung", label: t.invoice, type: "reference", table: "rechnungen", required: true },
            { name: "betrag", label: t.amount, type: "money", currency: "EUR", required: true },
            { name: "datum", label: t.date, type: "date", required: true },
            { name: "notiz", label: t.note, type: "text", maxLength: 200 },
          ],
          rules: {},
        },
      ],
    },
    displays: [
      {
        table: "kunden",
        value: {
          title: "name",
          facts: ["e_mail"],
          tiles: { picture: null, fields: ["e_mail"], choice: null, sum: null },
          calendar: { start: null, end: null, color: null },
        },
      },
      {
        table: "rechnungen",
        value: {
          title: "nr",
          facts: ["kunde", "brutto", "offen"],
          tiles: { picture: "pdf", fields: ["kunde", "brutto", "offen"], choice: null, sum: null },
          calendar: { start: "faellig", end: null, color: null },
        },
      },
      {
        table: "mahnstatus",
        value: {
          title: null,
          facts: ["rechnung", "stufe", "naechster_schritt"],
          tiles: { picture: null, fields: ["rechnung", "stufe"], choice: "stufe", sum: null },
          calendar: { start: null, end: null, color: null },
        },
      },
      {
        table: "zahlungen",
        value: {
          title: "notiz",
          facts: ["rechnung", "betrag"],
          tiles: { picture: null, fields: ["rechnung", "betrag"], choice: null, sum: null },
          calendar: { start: "datum", end: null, color: null },
        },
      },
    ],
    views: [
      { table: "rechnungen", name: t.all, kind: "table", config: { columns: ["nr", "kunde", "datum", "faellig", "brutto", "offen"] } },
      { table: "rechnungen", name: t.due, kind: "calendar", config: {} },
    ],
    examples: [
      { key: "kueche", table: "kunden", values: { name: "Küche Lindqvist", e_mail: "kueche@example.invalid" } },
      { key: "haus", table: "kunden", values: { name: "Haus Bergmann", e_mail: "haus@example.invalid" } },
      { key: "cafe", table: "kunden", values: { name: "Campus-Café Nord", e_mail: "cafe@example.invalid" } },
      ...["kueche", "haus", "cafe", "kueche"].map((customer, i) => ({
        key: `invoice${i}`,
        table: "rechnungen",
        values: {
          kunde: { record: customer },
          datum: "2026-12-01",
          faellig: "2026-12-15",
          bestellnummer: t.exampleOrder({ number: i + 1 }),
          positionen: [{ bezeichnung: t.exampleWork, menge: 1000, einzelpreis: 1000000, ust_satz: 1900 }],
          ust: 1900,
          brutto: 11900,
        },
      })),
      {
        key: "payment0",
        table: "zahlungen",
        values: { rechnung: { record: "invoice0" }, betrag: 5000, datum: "2026-12-02", notiz: t.examplePayment },
      },
      {
        key: "payment1",
        table: "zahlungen",
        values: { rechnung: { record: "invoice1" }, betrag: 11900, datum: "2026-12-02", notiz: t.examplePayment },
      },
    ],
  };
}
