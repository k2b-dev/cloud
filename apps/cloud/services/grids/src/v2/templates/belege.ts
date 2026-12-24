import { receiptSummary, receiptTexts } from "./belege-texts";
import type { BaseTemplate } from "./model";
import { receiptReadme, receiptSource } from "./receipt-source";

/** A small, readable ASCII PDF fixture; offsets are bytes because every character is ASCII. */
const samplePdf = (() => {
  const stream = "BT /F1 18 Tf 50 780 Td (EXAMPLE RECEIPT) Tj 0 -30 Td /F1 12 Tf (Not a real receipt. For template examples only.) Tj ET\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const [i, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("")}`;
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
})();

export function receiptsTemplate(locale: string): BaseTemplate {
  const t = receiptTexts(locale);
  return {
    id: "belege",
    code: { entry: "code.ts", files: { "code.ts": receiptSource(locale), "README.md": receiptReadme(locale) } },
    sign: receiptSummary(locale).sign,
    schema: {
      version: 1,
      tables: [
        {
          name: "belege",
          label: t.receipts,
          record: t.receipt,
          fields: [
            { name: "nr", label: t.number, type: "sequence", prefix: "BE-", width: 5 },
            { name: "datei", label: t.file, type: "file", required: true },
            { name: "datum", label: t.date, type: "date", required: true },
            { name: "lieferant", label: t.supplier, type: "text", maxLength: 200, required: true },
            { name: "belegnummer", label: t.receiptNumber, type: "text", maxLength: 100, required: true },
            { name: "brutto", label: t.gross, type: "money", currency: "EUR", required: true },
            {
              name: "ust_zeilen",
              label: t.vatLines,
              type: "list",
              maxItems: 500,
              fields: [
                { name: "ust_satz", label: t.vatRate, type: "decimal", scale: 2, unit: "%", required: true },
                { name: "netto", label: t.net, type: "money", currency: "EUR", required: true },
                { name: "ust", label: t.vat, type: "money", currency: "EUR", required: true },
                {
                  name: "brutto",
                  label: t.lineTotal,
                  type: "money",
                  currency: "EUR",
                  formula: { op: "add", args: [{ ref: "netto" }, { ref: "ust" }] },
                },
              ],
            },
            { name: "zeilen_brutto", label: t.linesTotal, type: "sum", list: "ust_zeilen", of: "brutto", currency: "EUR" },
            { name: "kategorie", label: t.category, type: "select", options: [t.office, t.supplies, t.travel, t.other] },
            { name: "genehmigt_von", label: t.approvedBy, type: "person" },
          ],
          rules: {
            finalise: { sequenceField: "nr", requires: ["genehmigt_von"] },
            checks: [
              {
                name: "brutto",
                when: { op: "or", args: [{ op: "draft" }, { op: "eq", args: [{ ref: "brutto" }, { ref: "zeilen_brutto" }] }] },
                message: t.totalsRule,
              },
            ],
            unique: [{ name: "lieferant_belegnummer", fields: ["lieferant", "belegnummer"], message: t.uniqueRule }],
            search: ["lieferant", "belegnummer"],
          },
        },
      ],
    },
    displays: [
      {
        table: "belege",
        value: {
          title: "belegnummer",
          facts: ["lieferant", "brutto", "datum"],
          tiles: { picture: "datei", fields: ["lieferant", "brutto", "datum"], choice: "kategorie", sum: null },
          calendar: { start: "datum", end: null, color: "kategorie" },
        },
      },
    ],
    views: [
      { table: "belege", name: t.tiles, kind: "tiles", config: {} },
      {
        table: "belege",
        name: t.all,
        kind: "table",
        config: { columns: ["belegnummer", "lieferant", "datum", "brutto", "kategorie", "genehmigt_von", "datei"] },
      },
    ],
    exampleFiles: [{ key: "receipt", name: "example-receipt.pdf", type: "application/pdf", bytes: samplePdf }],
    examples: [
      {
        key: "receipt1",
        table: "belege",
        values: {
          datei: { file: "receipt" },
          datum: "2026-12-01",
          lieferant: t.exampleSupplier1,
          belegnummer: "EXAMPLE-001",
          brutto: 11900,
          kategorie: t.office,
          ust_zeilen: [{ ust_satz: 1900, netto: 10000, ust: 1900 }],
        },
      },
      {
        key: "receipt2",
        table: "belege",
        values: {
          datei: { file: "receipt" },
          datum: "2026-12-02",
          lieferant: t.exampleSupplier1,
          belegnummer: "EXAMPLE-002",
          brutto: 2140,
          kategorie: t.office,
          ust_zeilen: [{ ust_satz: 700, netto: 2000, ust: 140 }],
        },
      },
      {
        key: "receipt3",
        table: "belege",
        values: {
          datei: { file: "receipt" },
          datum: "2026-12-03",
          lieferant: t.exampleSupplier2,
          belegnummer: "EXAMPLE-001",
          brutto: 7020,
          kategorie: t.supplies,
          ust_zeilen: [
            { ust_satz: 1900, netto: 5000, ust: 950 },
            { ust_satz: 700, netto: 1000, ust: 70 },
          ],
        },
      },
    ],
  };
}
