import { i18n } from "@k2b/stdlib";
import { invoiceDunningSource } from "./invoice-dunning-source";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      automationTitle: "Calculate VAT",
      readme:
        "Prepares invoices, calculates VAT and lists overdue invoices with their dunning status. A person reviews and issues each invoice in Grids.\n\nThe overdue list shows finalized invoices with a due date before today and a positive outstanding amount. Finalized reversals remove their original invoices from this list. Days overdue use calendar days in the visitor's time zone. Maintain the dunning level and next action in Grids, in the separate Dunning status table with one row per invoice; this leaves issued invoices locked. Without a recorded next action, the page suggests checking payment and deciding the next step. It neither sends reminders nor advances a level. Each request reads at most 50 invoices and two related pages of at most 50 rows, with paging. Visitors need Read access to the base.\n\nConfigure the page audience, grant the Code account Edit access to the base, approve and activate the Code explicitly. Existing bases and saved Code are not changed automatically.",
      accessDenied: "Ask the base manager to configure access to this page.",
      expectedInteger: "Expected a scaled integer",
      expectedLines: "Expected invoice lines",
      invalidLine: "Invalid invoice line",
      netMismatch: "Invoice net differs from line totals",
      alreadyIssued: "Already issued",
      upToDate: "Amounts are up to date",
      prepared: "Amounts prepared",
      incomplete: "Complete the invoice details before preparing its amounts.",
      invalidPage: "Invalid page",
      listTitle: "Prepare invoices",
      intro: "Code calculates VAT and gross amounts. Review and issue each invoice yourself in Grids.",
      invoices: "Invoices",
      invoice: "Invoice",
      status: "Status",
      gross: "Gross",
      issued: "Issued",
      draft: "Draft",
      empty: "No invoices yet. Create a draft in Grids, then return here.",
      previous: "Previous",
      next: "Next",
      prepareTitle: "Prepare invoice",
      draftInvoice: "Draft invoice",
      net: "Net",
      vat: "VAT",
      preparationHint: "Preparation saves the amounts. Review the invoice in Grids before you issue it.",
      issuedHint: "This invoice is already issued.",
      prepare: "Prepare amounts",
      allInvoices: "All invoices",
      dunning: "Overdue invoices",
    },
    de: {
      automationTitle: "USt berechnen",
      readme:
        "Bereitet Rechnungen vor, berechnet Umsatzsteuer und zeigt überfällige Rechnungen mit ihrem Mahnstand. Eine Person prüft jede Rechnung und stellt sie in Grids aus.\n\nDie Mahnliste zeigt ausgestellte Rechnungen mit einer Fälligkeit vor heute und einem positiven offenen Betrag. Finalisierte Stornos entfernen ihre ursprünglichen Rechnungen aus dieser Liste. Überfällige Tage sind Kalendertage in der Zeitzone der betrachtenden Person. Pflege Mahnstufe und nächsten Schritt in Grids in der separaten Tabelle Mahnstand mit einem Eintrag je Rechnung; ausgestellte Rechnungen bleiben gesperrt. Ohne eingetragenen nächsten Schritt schlägt die Seite vor, Zahlung und weiteres Vorgehen zu prüfen. Sie versendet nichts und erhöht keine Mahnstufe. Jede Anfrage liest höchstens 50 Rechnungen und zwei zugehörige Seiten mit jeweils höchstens 50 Einträgen; weitere Rechnungen sind über die Seitennavigation erreichbar. Besuchende brauchen Leserecht auf die Base.\n\nRichte den Seitenzugriff ein, gib dem Code-Konto Bearbeitungsrecht auf die Base und bestätige und aktiviere den Code ausdrücklich. Bestehende Bases und gespeicherter Code ändern sich nicht automatisch.",
      accessDenied: "Bitte die Base-Verwaltung, den Zugriff auf diese Seite einzurichten.",
      expectedInteger: "Eine skalierte Ganzzahl wird erwartet",
      expectedLines: "Rechnungspositionen werden erwartet",
      invalidLine: "Ungültige Rechnungsposition",
      netMismatch: "Der Nettobetrag stimmt nicht mit den Positionen überein",
      alreadyIssued: "Bereits ausgestellt",
      upToDate: "Die Beträge sind aktuell",
      prepared: "Beträge vorbereitet",
      incomplete: "Vervollständige die Rechnungsangaben, bevor du die Beträge vorbereitest.",
      invalidPage: "Ungültige Seite",
      listTitle: "Rechnungen vorbereiten",
      intro: "Code berechnet Umsatzsteuer und Bruttobeträge. Prüfe jede Rechnung und stelle sie selbst in Grids aus.",
      invoices: "Rechnungen",
      invoice: "Rechnung",
      status: "Status",
      gross: "Brutto",
      issued: "Ausgestellt",
      draft: "Entwurf",
      empty: "Noch keine Rechnungen. Lege in Grids einen Entwurf an und kehre dann hierher zurück.",
      previous: "Zurück",
      next: "Weiter",
      prepareTitle: "Rechnung vorbereiten",
      draftInvoice: "Rechnungsentwurf",
      net: "Netto",
      vat: "USt.",
      preparationHint: "Die Vorbereitung speichert die Beträge. Prüfe die Rechnung in Grids, bevor du sie ausstellst.",
      issuedHint: "Diese Rechnung ist bereits ausgestellt.",
      prepare: "Beträge vorbereiten",
      allInvoices: "Alle Rechnungen",
      dunning: "Mahnliste",
    },
  },
});

/** Checked as Code, never executed by Grids. Installation locale and source travel with the base's archive. */
export function invoiceSource(locale: string): string {
  const resolved = messages.resolve([locale]);
  return `import { app, owner, html, CodeError } from "@sdk";
import { money } from "@k2b/stdlib";
import { einvoice } from "@k2b/stdlib/finance";

const t = ${JSON.stringify(resolved.t)};
const locale = ${JSON.stringify(locale)};

// Set the groups allowed to prepare invoices before switching this page on.
// Empty denies every visitor. The automation separately needs this Code's explicit Edit grant on the base.
const allowedGroupIds: string[] = [];
app.use(async (c, next) => {
  if (!c.user?.groupIds.some(id => allowedGroupIds.includes(id)))
    return c.json({ error: t.accessDenied }, 403);
  return next();
});

function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new Error(t.expectedInteger);
  return value;
}
function decimal(value: unknown, scale: number): string {
  const n = integer(value);
  const digits = String(Math.abs(n)).padStart(scale + 1, "0");
  return (n < 0 ? "-" : "") + digits.slice(0, -scale) + "." + digits.slice(-scale);
}
function totals(record: Record<string, unknown>) {
  if (!Array.isArray(record.positionen) || !record.positionen.length) return null;
  if (!Number.isSafeInteger(record.netto)) return null;
  const lines = [];
  for (const [i, line] of record.positionen.entries()) {
    if (!line || typeof line !== "object" || typeof line.bezeichnung !== "string" || line.bezeichnung.length === 0 ||
        ![line.menge, line.einzelpreis, line.ust_satz].every(Number.isSafeInteger)) return null;
    lines.push({ id: String(i + 1), name: line.bezeichnung, quantity: decimal(line.menge, 3),
      unitPrice: decimal(line.einzelpreis, 4), taxRate: decimal(line.ust_satz, 2), unitCode: "C62" as const });
  }
  const calculated = einvoice.calculate(lines);
  if (!calculated.ok) throw new Error(calculated.error.message);
  if (calculated.data.netAmount !== decimal(record.netto, 2)) throw new Error(t.netMismatch);
  return { ust: money.fromDecimal(calculated.data.taxAmount, { currency: "EUR" }).amount,
    brutto: money.fromDecimal(calculated.data.grossAmount, { currency: "EUR" }).amount };
}
async function prepare(recordId: string) {
  const { data: { record } } = await owner.v2.record.read({ table: "rechnungen", record: recordId });
  if (record.state === "final") return t.alreadyIssued;
  const wanted = totals(record);
  if (!wanted) return t.incomplete;
  if (record.ust === wanted.ust && record.brutto === wanted.brutto) return t.upToDate;
  await owner.v2.record.update({ table: "rechnungen", record: recordId, revision: integer(record.revision), values: wanted,
    idempotencyKey: "invoice-vat:" + recordId + ":" + record.revision });
  return t.prepared;
}
app.on("grids.v2_record.saved", { title: ${JSON.stringify(resolved.t.automationTitle)} }, async event => {
  if (event.data.table === "rechnungen") await prepare(String(event.data.record));
});

const amount = (value: unknown) => typeof value === "number" ? money.format(money.fromMinor(value, "EUR"), { locale }) : "—";
app.get("/", { title: ${JSON.stringify(resolved.t.listTitle)} }, async c => {
  const raw = c.req.query("offset") ?? "0";
  const offset = Number(raw);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000) return c.json({ error: t.invalidPage }, 400);
  const { data } = await owner.v2.records.list({ table: "rechnungen", limit: 50, offset });
  return html\`<title>\${t.listTitle}</title><style>.table a { color: var(--k2-text); text-decoration: none; font-weight: 500; } .table a:hover { text-decoration: underline; }</style><main class="page">
    <h1>\${t.listTitle}</h1><p>\${t.intro}</p>
    <section class="section"><h2>\${t.invoices}</h2>
    \${data.rows.length ? html\`<table class="table"><thead><tr><th>\${t.invoice}</th><th>\${t.status}</th><th class="num">\${t.gross}</th></tr></thead>
      <tbody>\${data.rows.map(row => html\`<tr><td><a href="/invoices/\${String(row.id)}">\${String(row.nr ?? row.bestellnummer ?? row.id)}</a></td>
        <td>\${row.state === "final" ? t.issued : t.draft}</td><td class="num">\${amount(row.brutto)}</td></tr>\`)}</tbody></table>\`
      : html\`<p>\${t.empty}</p>\`}
    \${offset > 0 ? html\`<a href="/?offset=\${Math.max(0, offset - 50)}">\${t.previous}</a>\` : ""}
    \${offset + data.rows.length < data.matching && offset + 50 <= 100000 ? html\`<a href="/?offset=\${offset + 50}">\${t.next}</a>\` : ""}
    </section><nav><a class="btn" href="/mahnliste">\${t.dunning}</a></nav></main>\`;
});
app.get("/invoices/:record", { title: ${JSON.stringify(resolved.t.invoice)} }, async c => {
  const { data: { record } } = await owner.v2.record.read({ table: "rechnungen", record: c.req.param("record") });
  const wanted = totals(record);
  return html\`<title>\${t.invoice}</title><main class="page"><h1>\${String(record.nr ?? record.bestellnummer ?? t.draftInvoice)}</h1>
    <p>\${t.net}: \${amount(record.netto)} · \${t.vat}: \${amount(wanted?.ust)} · \${t.gross}: \${amount(wanted?.brutto)}</p>
    <p>\${wanted ? t.preparationHint : t.incomplete}</p>
    \${record.state === "final" ? html\`<p>\${t.issuedHint}</p>\` : html\`<form method="post" action="/invoices/\${String(record.id)}">
      <button class="btn primary" \${wanted ? "" : "disabled"}>\${t.prepare}</button></form>\`}
    <p><a class="btn" href="/">\${t.allInvoices}</a></p></main>\`;
});
app.post("/invoices/:record", { title: ${JSON.stringify(resolved.t.prepareTitle)} }, async c => {
  try {
    await prepare(c.req.param("record"));
    return c.redirect("/invoices/" + c.req.param("record"));
  } catch (error) {
    if (error instanceof CodeError) return c.json({ error: error.message, code: error.code }, error.status);
    throw error;
  }
});
${invoiceDunningSource(locale)}
export default app;
`;
}

/** Plain-language project summary, saved and exported with the exact source. */
export const invoiceReadme = (locale: string): string => messages.resolve([locale]).t.readme;
