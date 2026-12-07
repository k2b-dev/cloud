import { i18n } from "@k2b/stdlib";
import { crmTexts } from "./crm-texts";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: "Pipeline report",
      intro: "Review deals by phase. Edit deals and activities in Grids.",
      all: "All phases",
      phase: "Phase",
      show: "Show deals",
      deal: "Deal",
      company: "Company",
      value: "Value",
      weighted: "Weighted value",
      closing: "Closing date",
      undated: "No date recorded",
      page: "This page",
      count: "Deals on this page",
      totals:
        "Values and phase summaries cover only the deals on this page, including won and lost deals. Weighted value uses each deal’s recorded probability; it is not a forecast.",
      results: "Showing {shown} of {matching} matching deals ({total} in the base).",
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
        "Shows deals by phase, with values and weighted values on the current page, for the configured group of base readers.\n\nConfigure the page’s group, grant the Code account Read access to the base, approve and activate explicitly. The group list starts empty. Visitors also need Read access to the base: the report shows the shared pipeline, not just their own deals.\n\nThe page reads at most 50 deals per request, sorted by closing date, with a phase filter and paging. Counts beside the list cover all matching deals; monetary totals and phase summaries cover only the current page, including won and lost deals. Weighted values use the probabilities stored in Grids, not a forecast. The page changes no records and sends nothing. Edit deals and activities in Grids. Archive imports neither activate Code nor grant access.",
    },
    de: {
      title: "Pipeline-Bericht",
      intro: "Sieh Deals nach Phase. Deals und Aktivitäten bearbeitest du in Grids.",
      all: "Alle Phasen",
      phase: "Phase",
      show: "Deals anzeigen",
      deal: "Deal",
      company: "Firma",
      value: "Wert",
      weighted: "Gewichteter Wert",
      closing: "Abschlussdatum",
      undated: "Noch kein Datum eingetragen",
      page: "Diese Seite",
      count: "Deals auf dieser Seite",
      totals:
        "Werte und Phasensummen umfassen nur die Deals auf dieser Seite, einschließlich gewonnener und verlorener Deals. Der gewichtete Wert nutzt die eingetragene Wahrscheinlichkeit und ist keine Prognose.",
      results: "{shown} von {matching} passenden Deals ({total} in der Base).",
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
        "Zeigt Deals nach Phase mit Werten und gewichteten Werten der aktuellen Seite für die eingerichtete Gruppe mit Leserecht auf die Base.\n\nRichte die Seitengruppe ein, gib dem Code-Konto Leserecht auf die Base und bestätige und aktiviere den Code ausdrücklich. Die Gruppenliste ist zunächst leer. Besuchende brauchen ebenfalls Leserecht auf die Base: Der Bericht zeigt die gemeinsame Pipeline und nicht nur eigene Deals.\n\nDie Seite liest höchstens 50 Deals je Aufruf, nach Abschlussdatum sortiert, mit Phasenfilter und Blättern. Die Trefferzahl umfasst alle passenden Deals; Geldwerte und Phasensummen umfassen nur die aktuelle Seite, einschließlich gewonnener und verlorener Deals. Gewichtete Werte nutzen die in Grids hinterlegten Wahrscheinlichkeiten und sind keine Prognose. Die Seite verändert keine Datensätze und versendet nichts. Deals und Aktivitäten bearbeitest du in Grids. Ein Archivimport aktiviert keinen Code und vergibt keine Rechte.",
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
  const results = t.results.replace(/\\{(shown|matching|total)\\}/g, (_match,key) => String(key === "shown" ? deals.rows.length : key === "matching" ? deals.matching : deals.total));
  return html\`<style>
.pipeline-filter{max-width:30rem}.pipeline-filter select{min-width:0;width:100%}.pipeline-filter .field{min-width:0}
.pipeline-metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:1rem;margin:1.5rem 0}.pipeline-metric{border:var(--k2-hairline);border-radius:var(--k2-r-control);padding:1rem;min-width:0}.pipeline-metric dt{color:var(--k2-muted)}.pipeline-metric dd{margin:.5rem 0 0;font:var(--k2-t-lead);overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.pipeline-phases{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:.75rem;list-style:none;padding:0}.pipeline-phase{border:var(--k2-hairline);border-radius:var(--k2-r-control);padding:1rem;min-width:0;overflow-wrap:anywhere}.pipeline-phase p{margin:.5rem 0 0}.pipeline-phase .muted{font:var(--k2-t-meta)}
.pipeline-deals{padding:0;list-style:none}.pipeline-deal{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr) minmax(0,1fr);gap:1rem;padding:1rem 0;border-bottom:var(--k2-hairline);align-items:start}.pipeline-deal>*{min-width:0;overflow-wrap:anywhere}.pipeline-deal p{margin:.35rem 0 0}.pipeline-values{margin:0}.pipeline-values dt{font:var(--k2-t-meta);color:var(--k2-muted)}.pipeline-values dd{margin:.35rem 0 .75rem;font-variant-numeric:tabular-nums}.pipeline-closing{margin:0}
@media(max-width:40rem){.pipeline-metrics{grid-template-columns:minmax(0,1fr);gap:.5rem}.pipeline-metric{display:flex;align-items:baseline;justify-content:space-between;gap:1rem}.pipeline-metric dd{margin:0}.pipeline-phases{grid-template-columns:repeat(2,minmax(0,1fr))}.pipeline-deal{grid-template-columns:minmax(0,1fr);gap:.75rem}.pipeline-values{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.5rem}.pipeline-values dd{margin-bottom:0}.pipeline-filter{flex-direction:column;align-items:stretch}}
</style><title>\${t.title}</title><main class="page"><h1>\${t.title}</h1><p>\${t.intro}</p>
<form class="row pipeline-filter" method="get" action="/"><label class="field"><span>\${t.phase}</span><select name="phase"><option value="">\${t.all}</option>\${phases.map(name => html\`<option value="\${name}" \${phase === name ? "selected" : ""}>\${name}</option>\`)}</select></label><button class="btn">\${t.show}</button></form>
<section class="section" aria-label="\${t.page}"><h2>\${t.page}</h2><p class="muted">\${results}</p><dl class="pipeline-metrics"><div class="pipeline-metric"><dt>\${t.count}</dt><dd>\${deals.rows.length}</dd></div><div class="pipeline-metric"><dt>\${t.value}</dt><dd>\${money(sum(deals.rows,"wert"))}</dd></div><div class="pipeline-metric"><dt>\${t.weighted}</dt><dd>\${money(sum(deals.rows,"gewichteter_wert"))}</dd></div></dl><p class="notice">\${t.totals}</p></section>
\${deals.rows.length ? html\`<section class="section"><h2>\${t.phases}</h2><ul class="pipeline-phases">\${phases.map(name => { const rows = deals.rows.filter(row => row.phase === name); return html\`<li class="pipeline-phase"><strong>\${name}</strong><p>\${rows.length} \${rows.length === 1 ? t.deal : t.deals}</p><p>\${money(sum(rows,"wert"))}</p><p class="muted">\${t.weighted}: \${money(sum(rows,"gewichteter_wert"))}</p></li>\`; })}</ul></section><section class="section"><h2>\${t.deals}</h2><ul class="pipeline-deals">\${deals.rows.map(row => html\`<li class="pipeline-deal"><div><strong>\${String(row.name ?? "")}</strong><p>\${deals.titles.firma?.[String(row.firma)] ?? t.company}</p><p class="muted">\${String(row.phase ?? "")}</p></div><dl class="pipeline-values"><div><dt>\${t.value}</dt><dd>\${money(cents(row.wert))}</dd></div><div><dt>\${t.weighted}</dt><dd>\${money(cents(row.gewichteter_wert))}</dd></div></dl><div class="pipeline-closing"><span class="muted">\${t.closing}</span><p>\${closing(row.abschluss)}</p></div></li>\`)}</ul></section>\` : html\`<p class="notice">\${t.empty}</p>\`}
<nav class="row" aria-label="\${t.paging}">\${offset > 0 ? html\`<a class="btn" href="\${link(Math.max(0,offset-50))}">\${t.previous}</a>\` : ""}\${offset+50 < deals.matching && offset+50 <= 100000 ? html\`<a class="btn" href="\${link(offset+50)}">\${t.next}</a>\` : ""}</nav></main>\`;
});
export default app;
`;
}
