import { i18n } from "@k2b/stdlib";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: "Export receipts",
      detail: "Prepare posting",
      exportTitle: "Create DATEV file",
      readme:
        "Exports finalized receipts as DATEV 700/13 EUR posting files.\n\nA person checks and finalizes each receipt in Grids, supplies the accounting details and checks the downloaded file before importing it. Each file contains one receipt. Each VAT line becomes one posting; accounts and tax keys are never guessed. The export does not attach receipt files, finalize DATEV batches or track previous downloads. Configure the page audience, grant the Code account Read access to the base, approve and activate the Code explicitly. Camera and AI capture are not included.",
      intro: "Check and finalize receipts in Grids. Prepare their accounting details here, then download a DATEV file.",
      notFound: "This receipt no longer exists. Return to the receipt list.",
      failure: "Check receipts",
      failed: "The receipt could not be loaded. Return to the list and try again.",
      documentHint: "Up to 36 letters, digits or _$&%*+-/.",
      filePrefix: "receipt-",
      denied: "Ask the base manager to configure access to this page.",
      invalidPage: "This page number is not valid.",
      gross: "Gross",
      draft: "Draft",
      final: "Finalized",
      empty: "No receipts yet. Add a receipt in Grids, then return here.",
      previous: "Previous",
      next: "Next",
      all: "All receipts",
      unavailable: "Finalize this receipt in Grids before exporting it.",
      invalidReceipt:
        "This receipt cannot be exported. Check its date, gross amount and VAT lines in Grids. The export supports up to 50 VAT lines per receipt.",
      accounting: "Accounting details",
      hint: "Use the accounts and tax keys agreed with your accountant. A blank tax key leaves tax handling to the account configuration. The receipt date is the posting period.",
      consultant: "Consultant number",
      client: "Client number",
      fiscal: "Fiscal year starts",
      length: "Account length",
      document: "Document number",
      text: "Posting text",
      line: "VAT line",
      vat: "VAT rate",
      net: "Net",
      tax: "VAT",
      account: "Account",
      counter: "Counteraccount",
      key: "Tax key (optional)",
      download: "Download DATEV file",
      review:
        "Check the file before importing it. Receipt files are not included. Downloads are not marked as exported; importing the same posting twice creates duplicates.",
      invalidInput:
        "Check the accounting details. Consultant: 4–7 digits (at least 1001); client: 1–5 digits; account length: 4–8. Accounts must fit that length plus one digit. Document numbers use at most 36 letters, digits or _$&%*+-/. Tax keys are blank or exactly four digits. The receipt date must lie in the chosen fiscal year.",
      changed: "The receipt changed. Open it again and check the accounting details before exporting.",
      zero: "Zero-value VAT lines are omitted from the export.",
    },
    de: {
      title: "Belege exportieren",
      detail: "Buchung vorbereiten",
      exportTitle: "DATEV-Datei erstellen",
      readme:
        "Exportiert finalisierte Belege als DATEV-Buchungsdateien im Format 700/13 in Euro.\n\nEine Person prüft und finalisiert jeden Beleg in Grids, trägt die Kontierung ein und prüft die heruntergeladene Datei vor dem Import. Jede Datei enthält einen Beleg. Jede USt-Zeile wird eine Buchung; Konten und Steuerschlüssel werden nicht geraten. Der Export enthält keine Belegdateien, schreibt DATEV-Stapel nicht fest und merkt sich keine bisherigen Downloads. Richte den Seitenzugriff ein, gib dem Code-Konto Leserecht auf die Base und bestätige und aktiviere den Code ausdrücklich. Kamera- und KI-Erfassung sind nicht enthalten.",
      intro: "Prüfe und finalisiere Belege in Grids. Bereite hier die Kontierung vor und lade anschließend eine DATEV-Datei herunter.",
      notFound: "Dieser Beleg ist nicht mehr vorhanden. Kehre zur Belegliste zurück.",
      failure: "Belege prüfen",
      failed: "Der Beleg konnte nicht geladen werden. Kehre zur Liste zurück und versuche es erneut.",
      documentHint: "Bis zu 36 Buchstaben, Ziffern oder _$&%*+-/.",
      filePrefix: "beleg-",
      denied: "Bitte die Base-Verwaltung, den Zugriff auf diese Seite einzurichten.",
      invalidPage: "Diese Seitenzahl ist ungültig.",
      gross: "Brutto",
      draft: "Entwurf",
      final: "Finalisiert",
      empty: "Noch keine Belege. Lege in Grids einen Beleg an und kehre dann hierher zurück.",
      previous: "Zurück",
      next: "Weiter",
      all: "Alle Belege",
      unavailable: "Finalisiere diesen Beleg in Grids, bevor du ihn exportierst.",
      invalidReceipt:
        "Dieser Beleg lässt sich nicht exportieren. Prüfe Datum, Bruttobetrag und USt-Zeilen in Grids. Der Export unterstützt bis zu 50 USt-Zeilen je Beleg.",
      accounting: "Kontierung",
      hint: "Nutze die mit deiner Buchhaltung vereinbarten Konten und Steuerschlüssel. Bei leerem Steuerschlüssel gilt die Steuerbehandlung des Kontos. Das Belegdatum ist der Buchungszeitraum.",
      consultant: "Beraternummer",
      client: "Mandantennummer",
      fiscal: "Wirtschaftsjahr beginnt",
      length: "Kontenlänge",
      document: "Belegnummer",
      text: "Buchungstext",
      line: "USt-Zeile",
      vat: "USt-Satz",
      net: "Netto",
      tax: "USt.",
      account: "Konto",
      counter: "Gegenkonto",
      key: "Steuerschlüssel (optional)",
      download: "DATEV-Datei herunterladen",
      review:
        "Prüfe die Datei vor dem Import. Belegdateien sind nicht enthalten. Downloads werden nicht als exportiert markiert; ein doppelter Import erzeugt doppelte Buchungen.",
      invalidInput:
        "Prüfe die Kontierung. Beraternummer: 4–7 Ziffern (mindestens 1001); Mandantennummer: 1–5 Ziffern; Kontenlänge: 4–8. Konten dürfen eine Ziffer länger sein. Belegnummern verwenden bis zu 36 Buchstaben, Ziffern oder _$&%*+-/. Steuerschlüssel bleiben leer oder haben genau vier Ziffern. Das Belegdatum muss im gewählten Wirtschaftsjahr liegen.",
      changed: "Der Beleg wurde geändert. Öffne ihn erneut und prüfe vor dem Export die Kontierung.",
      zero: "USt-Zeilen mit Nullbetrag werden beim Export ausgelassen.",
    },
  },
});

/** Ordinary, checked Code source; never run inside the Grids application. */
export function receiptSource(locale: string): string {
  const t = messages.resolve([locale]).t;
  return `import { app, owner, html, CodeError, datevCsv, type DatevPosting, type DatevCsvHeader } from "@sdk";
const t = ${JSON.stringify(t)};
const locale = ${JSON.stringify(locale)};
// Set the page audience before activation. Empty denies every visitor.
const allowedGroupIds: string[] = [];
// Set the accounting defaults agreed with your accountant before activation.
const datevDefaults = { consultant: "", client: "", fiscal: "", length: "4" };
app.use(async (c, next) => {
  if (!c.user?.groupIds.some(id => allowedGroupIds.includes(id))) return c.json({ error: t.denied }, 403);
  try { return await next(); }
  catch (error) {
    if (error instanceof CodeError && (error.status === 403 || error.status === 404))
      return c.json({ error: error.status === 404 ? t.notFound : t.denied }, error.status);
    return c.html(html\`<title>\${t.failure}</title><main class="page narrow"><h1>\${t.failure}</h1><p class="notice" role="alert">\${t.failed}</p><a class="btn" href="/">\${t.all}</a></main>\`, 500);
  }
});
const euro = new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" });
const amount = (v: unknown) => typeof v === "number" ? euro.format(v / 100) : "—";
const decimal = (n: number) => { const digits = String(Math.abs(n)).padStart(3,"0"); return digits.slice(0,-2) + "." + digits.slice(-2); };
const style = html\`<style>.receipt-list a{color:var(--k2-text);font-weight:500;text-decoration:none}.receipt-list a:hover{text-decoration:underline}.receipt-list{display:grid;gap:0}.receipt-row{display:flex;justify-content:space-between;align-items:start;gap:1rem;padding:1rem 0;border-bottom:var(--k2-hairline)}.receipt-row>div{min-width:0;overflow-wrap:anywhere}.receipt-row p{margin:.25rem 0}.receipt-total{white-space:nowrap}.accounting{display:grid;grid-template-columns:repeat(3,minmax(0,14rem));gap:1rem}.posting{margin:1rem 0;padding:1rem;border:var(--k2-hairline);border-radius:var(--k2-r-control)}.posting h3{margin-top:0}.field input{width:100%;min-width:0}.receipt-actions{display:flex;gap:.75rem;align-items:center;flex-wrap:wrap;margin-top:1.5rem}@media(max-width:600px){.accounting{grid-template-columns:minmax(0,1fr)}.receipt-row{gap:.5rem}.receipt-actions{align-items:stretch;flex-direction:column}}</style>\`;
function lines(record: Record<string, unknown>) {
  if (record.state !== "final" || typeof record.datum !== "string" || !/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(record.datum) ||
      !Number.isSafeInteger(record.brutto) || !Array.isArray(record.ust_zeilen) || !record.ust_zeilen.length || record.ust_zeilen.length > 50) return null;
  const result: { net: number; tax: number; gross: number; rate: number }[] = [];
  for (const row of record.ust_zeilen) {
    if (!row || typeof row !== "object" || typeof row.netto !== "number" || typeof row.ust !== "number" || typeof row.ust_satz !== "number" ||
        ![row.netto,row.ust,row.ust_satz,row.netto+row.ust].every(Number.isSafeInteger)) return null;
    result.push({ net: row.netto, tax: row.ust, gross: row.netto+row.ust, rate: row.ust_satz });
  }
  if (result.reduce((sum,row) => sum + row.gross, 0) !== record.brutto || !result.some(row => row.gross !== 0)) return null;
  return result;
}
function page(record: Record<string, unknown>, error = "", values?: FormData) {
  const rows = lines(record);
  const value = (key: string, fallback = "") => String(values?.get(key) ?? fallback);
  return html\`<title>\${t.detail}</title>\${style}<main class="page"><h1>\${t.detail}</h1>
    <p>\${String(record.lieferant ?? "")} · \${String(record.belegnummer ?? "")} · \${amount(record.brutto)}</p>
    \${error ? html\`<p class="notice" role="alert">\${error}</p>\` : ""}
    \${!rows ? html\`<p class="notice">\${record.state !== "final" ? t.unavailable : t.invalidReceipt}</p>\` : html\`
    <form method="post" action="/receipts/\${String(record.id)}/export.csv"><input type="hidden" name="revision" value="\${String(record.revision)}">
    <section class="section"><h2>\${t.accounting}</h2><p>\${t.hint}</p><div class="accounting">
    <label class="field">\${t.consultant}<input name="consultant" inputmode="numeric" pattern="[1-9][0-9]{3,6}" maxlength="7" required value="\${value("consultant",datevDefaults.consultant)}"></label>
    <label class="field">\${t.client}<input name="client" inputmode="numeric" pattern="[1-9][0-9]{0,4}" maxlength="5" required value="\${value("client",datevDefaults.client)}"></label>
    <label class="field">\${t.fiscal}<input name="fiscal" type="date" min="2000-01-01" max="2099-12-31" required value="\${value("fiscal",datevDefaults.fiscal)}"></label>
    <label class="field">\${t.length}<input name="length" type="number" min="4" max="8" required value="\${value("length",datevDefaults.length)}"></label>
    <label class="field">\${t.document}<input name="document" maxlength="36" aria-describedby="document-hint" required value="\${value("document",String(record.belegnummer ?? ""))}"><small id="document-hint">\${t.documentHint}</small></label>
    <label class="field">\${t.text}<input name="text" maxlength="60" value="\${value("text")}"></label></div></section>
    \${rows.map((row,i) => html\`<section class="posting"><h3>\${t.line} \${i+1} · \${t.vat} \${new Intl.NumberFormat(locale).format(row.rate/100)} %</h3>
    <p>\${t.net} \${amount(row.net)} · \${t.tax} \${amount(row.tax)} · \${t.gross} \${amount(row.gross)}</p>
    \${row.gross === 0 ? html\`<p>\${t.zero}</p>\` : html\`<div class="accounting">
    <label class="field">\${t.account}<input name="a\${i}" inputmode="numeric" pattern="[0-9]{1,9}" maxlength="9" required value="\${value("a"+i)}"></label>
    <label class="field">\${t.counter}<input name="c\${i}" inputmode="numeric" pattern="[0-9]{1,9}" maxlength="9" required value="\${value("c"+i)}"></label>
    <label class="field">\${t.key}<input name="k\${i}" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="0009" value="\${value("k"+i)}"></label></div>\`}</section>\`)}
    <p>\${t.review}</p><div class="receipt-actions"><button class="btn primary">\${t.download}</button><a class="btn" href="/">\${t.all}</a></div></form>\`}
    \${!rows ? html\`<p><a class="btn" href="/">\${t.all}</a></p>\` : ""}</main>\`;
}
app.get("/", { title: ${JSON.stringify(t.title)} }, async c => {
  const offset = Number(c.req.query("offset") ?? "0");
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000) return c.json({ error: t.invalidPage }, 400);
  const { data } = await owner.v2.records.list({ table: "belege", limit: 50, offset });
  return html\`<title>\${t.title}</title>\${style}<main class="page"><h1>\${t.title}</h1><p>\${t.intro}</p><section class="section receipt-list">
  \${!data.rows.length ? html\`<p>\${t.empty}</p>\` : data.rows.map(row => html\`<article class="receipt-row"><div><a href="/receipts/\${String(row.id)}">\${String(row.belegnummer ?? row.nr ?? row.id)}</a><p>\${String(row.lieferant ?? "")} · \${row.state === "final" ? t.final : t.draft}</p></div><span class="receipt-total">\${amount(row.brutto)}</span></article>\`)}
  <nav class="receipt-actions">\${offset > 0 ? html\`<a class="btn" href="/?offset=\${Math.max(0,offset-50)}">\${t.previous}</a>\` : ""}
  \${offset + data.rows.length < data.matching && offset + 50 <= 100000 ? html\`<a class="btn" href="/?offset=\${offset+50}">\${t.next}</a>\` : ""}</nav></section></main>\`;
});
app.get("/receipts/:record", { title: ${JSON.stringify(t.detail)} }, async c => {
  const { data: { record } } = await owner.v2.record.read({ table: "belege", record: c.req.param("record") });
  return page(record);
});
app.post("/receipts/:record/export.csv", { title: ${JSON.stringify(t.exportTitle)} }, async c => {
  const { data: { record } } = await owner.v2.record.read({ table: "belege", record: c.req.param("record") });
  const form = await c.req.formData();
  const rows = lines(record);
  if (!rows) return page(record, record.state !== "final" ? t.unavailable : t.invalidReceipt, form);
  if (form.get("revision") !== String(record.revision)) return page(record,t.changed,form);
  let chunks: string[];
  try {
    const field = (name: string) => String(form.get(name) ?? "");
    const header: DatevCsvHeader = { format: "datev-700-13", currency: "EUR", consultantNumber: field("consultant"), clientNumber: field("client"),
      fiscalYearStart: field("fiscal"), accountLength: Number(field("length")), periodStart: String(record.datum), periodEnd: String(record.datum),
      label: "Grids", finalize: false, createdAt: new Date().toISOString() };
    const csv = datevCsv(header);
    chunks = [csv.header];
    rows.forEach((row,i) => {
      if (row.gross === 0) return;
      const posting: DatevPosting = { amount: decimal(row.gross), direction: row.gross < 0 ? "H" : "S", account: field("a"+i), counterAccount: field("c"+i),
        documentDate: String(record.datum), documentNumber: field("document"), text: field("text"), ...(field("k"+i) ? { taxKey: field("k"+i) } : {}) };
      chunks.push(csv.row(posting));
    });
  } catch { return page(record,t.invalidInput,form); }
  return c.file(chunks, { name: t.filePrefix + String(record.id) + ".csv", type: "text/csv; charset=utf-8" });
});
export default app;
`;
}

export const receiptReadme = (locale: string): string => messages.resolve([locale]).t.readme;
