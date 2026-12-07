import { i18n } from "@k2b/stdlib";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: "Overdue invoices",
      due: "Due date",
      outstanding: "Outstanding",
      days: "Days overdue",
      level: "Dunning level",
      nextAction: "Next action",
      none: "No reminder yet",
      firstAction: "Check payment and prepare a reminder.",
      laterAction: "Check payment and decide the next step.",
      empty: "No overdue invoices on this page.",
      failed: "The overdue invoices could not be loaded.",
      retry: "Try again",
      back: "All invoices",
      asOf: "As of",
    },
    de: {
      title: "Mahnliste",
      due: "Fällig am",
      outstanding: "Offen",
      days: "Tage überfällig",
      level: "Mahnstufe",
      nextAction: "Nächster Schritt",
      none: "Noch keine Mahnung",
      firstAction: "Zahlung prüfen und Erinnerung vorbereiten.",
      laterAction: "Zahlung prüfen und weiteres Vorgehen festlegen.",
      empty: "Auf dieser Seite sind keine Rechnungen überfällig.",
      failed: "Die Mahnliste konnte nicht geladen werden.",
      retry: "Erneut versuchen",
      back: "Alle Rechnungen",
      asOf: "Stand",
    },
  },
});

/** Appended to the invoice project: the same audience and owner, with no writes or sending. */
export function invoiceDunningSource(locale: string): string {
  const d = messages.resolve([locale]).t;
  return `
const d = ${JSON.stringify(d)};
const dunningStyle = html\`<style>
.dunning-table { width:100%; table-layout:fixed; }
.dunning-table th:nth-child(1) { width:24%; }
.dunning-table th:nth-child(2) { width:12%; }
.dunning-table th:nth-child(3) { width:12%; }
.dunning-table th:nth-child(4) { width:12%; }
.dunning-table th:nth-child(5) { width:17%; }
.dunning-table th:nth-child(6) { width:23%; }
.dunning-table th,.dunning-table td { overflow-wrap:anywhere; vertical-align:top; }
.dunning-table a { color:var(--k2-text); font-weight:500; text-decoration:none; }
.dunning-table a:hover { text-decoration:underline; }
.dunning-table small { display:block; color:var(--k2-muted); }
.dunning-table .num { font-variant-numeric:tabular-nums; }
.dunning-foot { display:flex; flex-wrap:wrap; align-items:center; gap:12px; }
.dunning-foot small { margin-inline-start:auto; color:var(--k2-muted); }
@media(min-width:601px) {
 .dunning-table :is(th,td):nth-child(5) { padding-inline-start:12px; }
}
@media(max-width:600px) {
 .dunning-table thead { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
 .dunning-table tbody,.dunning-table tr { display:block; }
 .dunning-table tr { padding:12px 0; }
 .dunning-table tbody tr + tr { border-top:var(--k2-hairline); }
 .dunning-table tbody tr + tr td { border-top:0; }
 .dunning-table td { display:flex; justify-content:space-between; gap:16px; border:0; height:auto; padding:3px 0; text-align:end; }
 .dunning-table td:first-child { display:block; text-align:start; padding-bottom:8px; }
 .dunning-table td[data-label]::before { content:attr(data-label); text-align:start; color:var(--k2-muted); flex-shrink:0; }
 .dunning-table td > span { min-width:0; }
 .dunning-foot small { margin-inline-start:0; width:100%; }
}
</style>\`;
app.get("/mahnliste", { title: ${JSON.stringify(d.title)} }, async c => {
  const offset = Number(c.req.query("offset") ?? "0");
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000) return c.json({ error:t.invalidPage },400);
  try {
    const now = new Date();
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone:c.timeZone, year:"numeric", month:"2-digit", day:"2-digit" }).formatToParts(now);
    const asOf = new Intl.DateTimeFormat(c.locale, { timeZone:c.timeZone, dateStyle:"medium" }).format(now);
    const part = (type:string) => parts.find(p => p.type === type)!.value;
    const today = part("year")+"-"+part("month")+"-"+part("day");
    const todayTime = Date.parse(today+"T00:00:00Z");
    const yesterday = new Date(todayTime-86400000).toISOString().slice(0,10);
    const { data:invoices } = await owner.v2.records.list({ table:"rechnungen", filters:[
      {field:"state",in:["final"]},{field:"offen",min:1},{field:"faellig",max:yesterday}
    ], sort:{field:"faellig",direction:"asc"},limit:50,offset });
    const ids = invoices.rows.map(row => Number(row.id));
    const { data:reversals } = ids.length ? await owner.v2.records.list({ table:"rechnungen",filters:[{field:"reverses_id",in:ids},{field:"state",in:["final"]}],limit:50 }) : {data:{rows:[],matching:0}};
    const { data:statuses } = ids.length ? await owner.v2.records.list({ table:"mahnstatus",filters:[{field:"rechnung",in:ids}],limit:50 }) : {data:{rows:[],matching:0}};
    if (reversals.matching > reversals.rows.length || statuses.matching > statuses.rows.length) throw new Error("Related page is incomplete");
    const rows = invoices.rows.filter(row => !reversals.rows.some(reversal => reversal.reverses_id === row.id));
    return html\`<title>\${d.title}</title>\${dunningStyle}<main class="page"><h1>\${d.title}</h1>
    <table class="table dunning-table"><thead><tr><th>\${t.invoice}</th><th>\${d.due}</th><th class="num">\${d.outstanding}</th><th class="num">\${d.days}</th><th>\${d.level}</th><th>\${d.nextAction}</th></tr></thead>
    <tbody>\${rows.map(row => {
      const status = statuses.rows.find(status => status.rechnung === row.id);
      const level = typeof status?.stufe === "string" ? status.stufe : d.none;
      const next = typeof status?.naechster_schritt === "string" && status.naechster_schritt.trim() ? status.naechster_schritt : level === d.none ? d.firstAction : d.laterAction;
      const due = String(row.faellig);
      const date = new Intl.DateTimeFormat(c.locale,{timeZone:"UTC",dateStyle:"medium"}).format(new Date(due+"T00:00:00Z"));
      const days = new Intl.NumberFormat(locale).format(Math.round((todayTime-Date.parse(due+"T00:00:00Z"))/86400000));
      return html\`<tr><td><a href="/invoices/\${String(row.id)}">\${String(row.nr ?? row.id)}</a><small>\${invoices.titles.kunde?.[String(row.kunde)] ?? "—"}</small></td>
      <td data-label="\${d.due}"><span>\${date}</span></td><td class="num" data-label="\${d.outstanding}"><span>\${amount(row.offen)}</span></td>
      <td class="num" data-label="\${d.days}"><span>\${days}</span></td><td data-label="\${d.level}"><span>\${level}</span></td><td data-label="\${d.nextAction}"><span>\${next}</span></td></tr>\`;
    })}</tbody></table>
    \${!rows.length ? html\`<p>\${d.empty}</p>\` : ""}
    <nav class="dunning-foot">\${offset > 0 ? html\`<a class="btn" href="/mahnliste?offset=\${Math.max(0,offset-50)}">\${t.previous}</a>\` : ""}
    \${offset+invoices.rows.length < invoices.matching && offset+50 <= 100000 ? html\`<a class="btn" href="/mahnliste?offset=\${offset+50}">\${t.next}</a>\` : ""}
    <a class="btn" href="/">\${d.back}</a><small>\${d.asOf} \${asOf}</small></nav></main>\`;
  } catch {
    return c.html(html\`<title>\${d.title}</title><main class="page"><h1>\${d.title}</h1><p role="alert">\${d.failed}</p><a class="btn" href="/mahnliste?offset=\${offset}">\${d.retry}</a></main>\`,500);
  }
});
`;
}
