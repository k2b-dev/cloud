import { i18n } from "@k2b/stdlib";
import { crmTexts } from "./crm-texts";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: "Pipeline report",
      intro: "Edit deals and activities in Grids.",
      all: "All phases",
      phase: "Phase",
      show: "Show deals",
      deal: "Deal",
      value: "Value",
      weighted: "Weighted value",
      weightedShort: "Wtd. value",
      closing: "Closing date",
      undated: "No date recorded",
      page: "Values on this page",
      results: "{shown} of {matching} deals",
      phases: "Phases on this page",
      deals: "Deals",
      previous: "Previous",
      next: "Next",
      paging: "Browse deals",
      empty: "There are no deals on this page. Choose another phase or add deals in Grids.",
      denied: "Ask the base manager to configure access. You also need Read access to the base.",
      invalid: "The page address is invalid. Choose a phase again.",
      failure: "Pipeline report unavailable",
      failed: "The report could not be loaded. Try again.",
      back: "Open report",
      readme:
        "Shows deals by phase, with values and weighted values on the current page, for the configured group of base readers.\n\nConfigure the page’s group, grant the Code account Read access to the base, approve and activate explicitly. The group list starts empty. Visitors also need Read access to the base: the report shows the shared pipeline, not just their own deals.\n\nThe page reads at most 50 deals per request, sorted by closing date, with a phase filter and paging. Counts beside the list cover all matching deals; monetary totals and phase summaries cover only the current page, including won and lost deals. Weighted values use the probabilities stored in Grids, not a forecast. The page changes no records and sends nothing. Edit deals and activities in Grids. The filter’s phase list is saved at installation: after renaming phases in Grids, update that list in the Code source; the summary also includes other phase names found on the current page. Bar lengths use absolute phase values. Archive imports neither activate Code nor grant access.",
    },
    de: {
      title: "Pipeline-Bericht",
      intro: "Deals und Aktivitäten bearbeitest du in Grids.",
      all: "Alle Phasen",
      phase: "Phase",
      show: "Deals anzeigen",
      deal: "Deal",
      value: "Wert",
      weighted: "Gewichteter Wert",
      weightedShort: "Gew. Wert",
      closing: "Abschlussdatum",
      undated: "Noch kein Datum eingetragen",
      page: "Werte auf dieser Seite",
      results: "{shown} von {matching} Deals",
      phases: "Phasen auf dieser Seite",
      deals: "Deals",
      previous: "Zurück",
      next: "Weiter",
      paging: "Deals blättern",
      empty: "Auf dieser Seite stehen keine Deals. Wähle eine andere Phase oder lege Deals in Grids an.",
      denied: "Bitte die Base-Verwaltung, den Zugriff einzurichten. Du brauchst außerdem Leserecht auf die Base.",
      invalid: "Die Seitenadresse ist ungültig. Wähle erneut eine Phase.",
      failure: "Pipeline-Bericht nicht verfügbar",
      failed: "Der Bericht konnte nicht geladen werden. Versuche es erneut.",
      back: "Bericht öffnen",
      readme:
        "Zeigt Deals nach Phase mit Werten und gewichteten Werten der aktuellen Seite für die eingerichtete Gruppe mit Leserecht auf die Base.\n\nRichte die Seitengruppe ein, gib dem Code-Konto Leserecht auf die Base und bestätige und aktiviere den Code ausdrücklich. Die Gruppenliste ist zunächst leer. Besuchende brauchen ebenfalls Leserecht auf die Base: Der Bericht zeigt die gemeinsame Pipeline und nicht nur eigene Deals.\n\nDie Seite liest höchstens 50 Deals je Aufruf, nach Abschlussdatum sortiert, mit Phasenfilter und Blättern. Die Trefferzahl umfasst alle passenden Deals; Geldwerte und Phasensummen umfassen nur die aktuelle Seite, einschließlich gewonnener und verlorener Deals. Gewichtete Werte nutzen die in Grids hinterlegten Wahrscheinlichkeiten und sind keine Prognose. Die Seite verändert keine Datensätze und versendet nichts. Deals und Aktivitäten bearbeitest du in Grids. Die Phasenliste des Filters wird bei der Installation gespeichert: Passe sie nach dem Umbenennen von Phasen in Grids im Code an; die Übersicht enthält auch weitere Phasennamen der aktuellen Seite. Balkenlängen nutzen die absoluten Phasenwerte. Ein Archivimport aktiviert keinen Code und vergibt keine Rechte.",
    },
  },
});

export const crmReadme = (locale: string): string => messages.resolve([locale]).t.readme;

/** A bounded, read-only report. Visitors retain the platform's base-read check. */
export function crmSource(locale: string): string {
  const resolved = messages.resolve([locale]);
  const t = crmTexts(locale);
  return `import { app, owner, html, CodeError } from "@sdk";
const t = ${JSON.stringify(resolved.t)};
const locale = ${JSON.stringify(resolved.locale)};
const phases = ${JSON.stringify([t.new, t.qualified, t.proposal, t.won, t.lost])};
// Set the page audience before approving and enabling the page.
const allowedGroupIds: string[] = [];
app.use(async (c, next) => {
  try { return await next(); }
  catch (error) {
    const status = error instanceof CodeError && (error.status === 403 || error.status === 404) ? error.status : 500;
    return c.html(html\`<title>\${t.failure}</title><main class="page narrow"><h1>\${t.failure}</h1><p class="notice" data-tone="bad" role="alert">\${status === 500 ? t.failed : t.denied}</p><a class="btn" href="/">\${t.back}</a></main>\`, status);
  }
});
const count = new Intl.NumberFormat(locale);
const currency = new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" });
// Integer cents remain exact even when a page sum exceeds Number's safe range.
function cents(value: unknown): bigint {
  if (value === null || value === undefined) return 0n;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new Error("Invalid fixed-cent value");
  return BigInt(value);
}
function money(value: bigint) {
  const absolute = value < 0n ? -value : value;
  const whole = absolute / 100n;
  return currency.formatToParts(value < 0n ? whole === 0n ? -0 : -whole : whole)
    .map(part => part.type === "fraction" ? String(absolute % 100n).padStart(2,"0") : part.value).join("");
}
const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
function closing(value: unknown) {
  if (typeof value !== "string" || !/^\\d{4}-\\d{2}-\\d{2}$/.test(value)) return t.undated;
  const instant = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(instant) ? date.format(instant) : t.undated;
}
app.get("/", { title: ${JSON.stringify(resolved.t.title)} }, async c => {
  if (!c.user?.groupIds.some(id => allowedGroupIds.includes(id))) return c.json({ error: t.denied }, 403);
  const offset = Number(c.req.query("offset") ?? "0");
  const phase = c.req.query("phase") ?? "";
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000 || (phase !== "" && !phases.includes(phase))) return c.html(html\`<title>\${t.title}</title><main class="page narrow"><h1>\${t.title}</h1><p class="notice" role="alert">\${t.invalid}</p><a class="btn" href="/">\${t.back}</a></main>\`,400);
  const { data: deals } = await owner.v2.records.list({ table: "deals", filters: phase ? [{ field: "phase", in: [phase] }] : [], sort: { field: "abschluss", direction: "asc" }, limit: 50, offset });
  const sum = (rows: typeof deals.rows, field: string) => rows.reduce((total,row) => total + cents(row[field]),0n);
  const link = (at: number) => "/?" + new URLSearchParams({ phase, offset: String(at) });
  const results = offset > 0 || deals.rows.length < deals.matching
    ? t.results.replace(/\\{(shown|matching)\\}/g, (_match,key) => count.format(key === "shown" ? deals.rows.length : deals.matching))
    : count.format(deals.rows.length) + " " + (deals.rows.length === 1 ? t.deal : t.deals);
  const presentPhases = [...new Set([...phases, ...deals.rows.flatMap(row => typeof row.phase === "string" ? [row.phase] : [])])];
  const groups = presentPhases.map(name => { const rows = deals.rows.filter(row => row.phase === name); return { name, count: rows.length, value: sum(rows,"wert"), weighted: sum(rows,"gewichteter_wert") }; });
  const magnitude = (value: bigint) => value < 0n ? -value : value;
  const largest = groups.reduce((max,group) => magnitude(group.value) > max ? magnitude(group.value) : max,0n);
  return html\`<style>
.pipeline-filter{max-width:30rem}.pipeline-filter select{min-width:0;width:100%}.pipeline-filter .field{min-width:0}
.pipeline-count{margin:.75rem 0 0;color:var(--k2-muted)}
.pipeline-metrics{display:flex;flex-wrap:wrap;gap:1rem 4rem;margin:1rem 0}.pipeline-metric{min-width:0}.pipeline-metric dt{color:var(--k2-muted)}.pipeline-metric dd{margin:.5rem 0 0;font:var(--k2-t-figure);overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.pipeline-table{width:100%;border-collapse:collapse;table-layout:fixed;font:var(--k2-t-row)}.pipeline-table th,.pipeline-table td{text-align:left;padding:.65rem .5rem;border-bottom:var(--k2-hairline);overflow-wrap:anywhere;vertical-align:baseline}.pipeline-table th{color:var(--k2-muted);font-weight:400}.pipeline-table :is(th,td):first-child{padding-left:0}.pipeline-table :is(th,td):last-child{padding-right:0}.pipeline-table .number{text-align:right;font-variant-numeric:tabular-nums}
.pipeline-phase-table th:first-child{width:30%}.pipeline-phase-table th:nth-child(2){width:12%}.pipeline-phase-track{display:block;height:3px;margin-top:.5rem;background:var(--k2-line)}.pipeline-phase-bar{display:block;height:100%;background:var(--k2-blue)}.pipeline-phase-bar[data-negative=true]{background:var(--k2-muted)}
.pipeline-deals th:first-child{width:32%}.pipeline-deals th:nth-child(2){width:15%}.pipeline-deals th:last-child{width:10rem}.pipeline-deals :is(th,td):last-child{text-align:right;font-variant-numeric:tabular-nums;padding-left:1.5rem}.pipeline-company{display:block;color:var(--k2-muted)}.pipeline-mobile-label{display:none}
@media(max-width:40rem){.pipeline-metrics{gap:1rem 2rem}.pipeline-metric dd{font:var(--k2-t-lead)}.pipeline-phase-table th:first-child{width:27%}.pipeline-phase-table th:nth-child(2){width:12%}.pipeline-phase-table th,.pipeline-phase-table td{padding:.65rem .25rem}.pipeline-deals thead{position:absolute;width:1px;height:1px;padding:0;overflow:hidden;clip-path:inset(50%)}.pipeline-deals tbody{display:block}.pipeline-deal{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.25rem 1rem;padding:1rem 0;border-bottom:var(--k2-hairline);align-items:baseline}.pipeline-deals td{border:0;padding:0;min-width:0}.pipeline-deals .number,.pipeline-deals td.pipeline-closing{text-align:left;padding-left:0}.pipeline-deal-name{grid-column:1/-1}.pipeline-deal-phase{grid-column:1;grid-row:2}.pipeline-closing{grid-column:2;grid-row:2}.pipeline-value{grid-column:1;grid-row:3}.pipeline-weighted{grid-column:2;grid-row:3}.pipeline-mobile-label{display:block;color:var(--k2-muted);margin-top:.5rem}.pipeline-filter{flex-direction:column;align-items:stretch}}
</style><title>\${t.title}</title><main class="page"><h1>\${t.title}</h1><p>\${t.intro}</p>
<form class="row pipeline-filter" method="get" action="/"><label class="field"><span>\${t.phase}</span><select name="phase"><option value="">\${t.all}</option>\${phases.map(name => html\`<option value="\${name}" \${phase === name ? "selected" : ""}>\${name}</option>\`)}</select></label><button class="btn">\${t.show}</button></form>
<p class="pipeline-count">\${results}</p>
<section class="section" aria-label="\${t.page}"><h2>\${t.page}</h2><dl class="pipeline-metrics"><div class="pipeline-metric"><dt>\${t.value}</dt><dd>\${money(sum(deals.rows,"wert"))}</dd></div><div class="pipeline-metric"><dt>\${t.weighted}</dt><dd>\${money(sum(deals.rows,"gewichteter_wert"))}</dd></div></dl></section>
\${deals.rows.length ? html\`<section class="section"><h2>\${t.phases}</h2><table class="pipeline-table pipeline-phase-table"><thead><tr><th scope="col">\${t.phase}</th><th scope="col" class="number">\${t.deals}</th><th scope="col" class="number">\${t.value}</th><th scope="col" class="number">\${t.weightedShort}</th></tr></thead><tbody>\${groups.map(group => html\`<tr class="pipeline-phase"><td>\${group.name}<span class="pipeline-phase-track" aria-hidden="true"><span class="pipeline-phase-bar" data-negative="\${String(group.value < 0n)}" style="width:\${largest === 0n ? 0 : Number(magnitude(group.value) * 10000n / largest) / 100}%"></span></span></td><td class="number">\${count.format(group.count)}</td><td class="number">\${money(group.value)}</td><td class="number">\${money(group.weighted)}</td></tr>\`)}</tbody></table></section><section class="section"><h2>\${t.deals}</h2><table class="pipeline-table pipeline-deals"><thead><tr><th scope="col">\${t.deal}</th><th scope="col">\${t.phase}</th><th scope="col" class="number">\${t.value}</th><th scope="col" class="number">\${t.weightedShort}</th><th scope="col">\${t.closing}</th></tr></thead><tbody>\${deals.rows.map(row => html\`<tr class="pipeline-deal"><td class="pipeline-deal-name"><strong>\${String(row.name ?? "")}</strong><span class="pipeline-company">\${deals.titles.firma?.[String(row.firma)] ?? "—"}</span></td><td class="pipeline-deal-phase"><span class="pipeline-mobile-label">\${t.phase}</span>\${String(row.phase ?? "")}</td><td class="number pipeline-value"><span class="pipeline-mobile-label">\${t.value}</span>\${money(cents(row.wert))}</td><td class="number pipeline-weighted"><span class="pipeline-mobile-label">\${t.weightedShort}</span>\${money(cents(row.gewichteter_wert))}</td><td class="pipeline-closing"><span class="pipeline-mobile-label">\${t.closing}</span>\${closing(row.abschluss)}</td></tr>\`)}</tbody></table></section>\` : html\`<p class="muted">\${t.empty}</p>\`}
<nav class="row" aria-label="\${t.paging}">\${offset > 0 ? html\`<a class="btn" href="\${link(Math.max(0,offset-50))}">\${t.previous}</a>\` : ""}\${offset+50 < deals.matching && offset+50 <= 100000 ? html\`<a class="btn" href="\${link(offset+50)}">\${t.next}</a>\` : ""}</nav></main>\`;
});
export default app;
`;
}
