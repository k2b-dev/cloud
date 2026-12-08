import { i18n } from "@k2b/stdlib";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      readme:
        "Two inventory pages: borrowers see only their own loans and borrow available items for themselves. The return desk records returns.\n\nThe borrower page shares Code-read data only with its configured group, without giving visitors access to the base; administrator approval is required. Return desk visitors also need Read access to the base. Configure the borrowers' group and the return desk's group separately, grant the Code account Edit access to the base, approve and activate explicitly. Both audiences start empty. Grids checks that the end is not before the start and permits only one open loan per item. The Code page checks that the return date is not before the loan starts.",
      mine: "My loans",
      intro: "Borrow an item for yourself. Bring it to the return desk when you are finished.",
      loans: "Your loans",
      item: "Item",
      from: "From",
      until: "Until",
      period: "Period",
      returned: "Returned on {date}.",
      open: "Not returned yet.",
      empty: "You have no loans yet.",
      borrow: "Borrow an item",
      available: "Available items",
      choose: "Choose an item",
      noItems: "No items are available. Ask the return desk.",
      noItemsOnPage: "No items are available on this page. Check the next page.",
      borrowAction: "Borrow",
      availabilityHint: "An item is reserved when the loan is saved.",
      saved: "Your loan is saved.",
      desk: "Return desk",
      deskIntro: "Check the item and record its return. It is then available for another loan.",
      noReturns: "No open loans.",
      loanSentence: "Borrowed by {person}, {period}.",
      unknownPerson: "an unassigned person",
      returnedOn: "Returned on",
      returnAction: "Record return",
      returnSaved: "The return is saved.",
      previous: "Previous",
      next: "Next",
      itemPages: "Item pages",
      loanPages: "Loan pages",
      denied: "Ask the base manager to configure access to this page.",
      invalid: "Check the item and dates. The end cannot be before the start; a return cannot be before the loan starts.",
      unavailable: "This item is already on loan. Choose another available item.",
      changed: "This loan changed meanwhile. Check its current details before recording the return.",
      failed: "The change could not be confirmed. Check the current loans before trying again.",
      failure: "Check the loans",
      back: "Back to loans",
      invalidPage: "Invalid page",
    },
    de: {
      readme:
        "Zwei Inventarseiten: Ausleihende sehen nur ihre eigenen Ausleihen und leihen verfügbare Gegenstände für sich selbst aus. Die Theke erfasst Rückgaben.\n\nDie Ausleihseite zeigt von Code gelesene Daten nur der eingerichteten Gruppe, ohne ihr Zugriff auf die Base zu geben; dafür ist die Bestätigung durch einen Administrator nötig. Die Gruppe an der Theke braucht zusätzlich Leserecht auf die Base. Richte die Gruppe der Ausleihenden und die Gruppe an der Theke getrennt ein, gib dem Code-Konto Bearbeitungsrecht auf die Base und bestätige und aktiviere den Code ausdrücklich. Beide Gruppenlisten sind zunächst leer. Grids prüft, dass das Ende nicht vor dem Beginn liegt, und erlaubt je Gegenstand nur eine offene Ausleihe. Die Code-Seite prüft, dass die Rückgabe nicht vor dem Beginn der Ausleihe liegt.",
      mine: "Meine Ausleihen",
      intro: "Leihe einen Gegenstand für dich aus. Bring ihn nach Gebrauch zur Theke zurück.",
      loans: "Deine Ausleihen",
      item: "Gegenstand",
      from: "Von",
      until: "Bis",
      period: "Zeitraum",
      returned: "Am {date} zurückgegeben.",
      open: "Noch nicht zurückgegeben.",
      empty: "Du hast noch keine Ausleihen.",
      borrow: "Gegenstand ausleihen",
      available: "Verfügbare Gegenstände",
      choose: "Gegenstand wählen",
      noItems: "Es sind keine Gegenstände verfügbar. Frage an der Theke nach.",
      noItemsOnPage: "Auf dieser Seite sind keine Gegenstände verfügbar. Blättere weiter.",
      borrowAction: "Ausleihen",
      availabilityHint: "Mit dem Speichern ist der Gegenstand für dich ausgeliehen.",
      saved: "Deine Ausleihe ist gespeichert.",
      desk: "Rückgabe an der Theke",
      deskIntro: "Prüfe den Gegenstand und erfasse seine Rückgabe. Danach kann er erneut ausgeliehen werden.",
      noReturns: "Keine offenen Ausleihen.",
      loanSentence: "Von {person} ausgeliehen, {period}.",
      unknownPerson: "einer nicht zugeordneten Person",
      returnedOn: "Zurück am",
      returnAction: "Rückgabe erfassen",
      returnSaved: "Die Rückgabe ist gespeichert.",
      previous: "Zurück",
      next: "Weiter",
      itemPages: "Gegenstände blättern",
      loanPages: "Ausleihen blättern",
      denied: "Bitte die Base-Verwaltung, den Zugriff auf diese Seite einzurichten.",
      invalid: "Prüfe Gegenstand und Termine. Das Ende darf nicht vor dem Beginn liegen, die Rückgabe nicht vor der Ausleihe.",
      unavailable: "Dieser Gegenstand ist bereits ausgeliehen. Wähle einen anderen verfügbaren Gegenstand.",
      changed: "Diese Ausleihe wurde inzwischen geändert. Prüfe die aktuellen Angaben, bevor du die Rückgabe erfasst.",
      failed: "Die Änderung konnte nicht bestätigt werden. Prüfe die aktuellen Ausleihen, bevor du es erneut versuchst.",
      failure: "Ausleihen prüfen",
      back: "Zurück zu den Ausleihen",
      invalidPage: "Ungültige Seite",
    },
  },
});

/** Portable, inactive project; Core checks this source before a person grants and enables it. */
export function inventorySource(locale: string): string {
  const resolved = messages.resolve([locale]);
  return `import { app, owner, html, CodeError } from "@sdk";
const t = ${JSON.stringify(resolved.t)};
const locale = ${JSON.stringify(resolved.locale)};

// Set these independently before enabling the pages. Empty lists deny all visitors.
const borrowerGroupIds: string[] = [];
const deskGroupIds: string[] = [];
app.use(async (c, next) => {
  try { return await next(); }
  catch (error) {
    if (error instanceof CodeError && (error.status === 403 || error.status === 404)) return c.json({ error: t.denied }, error.status);
    return c.html(html\`<title>\${t.failure}</title><main class="page narrow"><h1>\${t.failure}</h1><p class="notice" data-tone="bad">\${t.failed}</p><a class="btn" href="\${c.req.path.startsWith("/returns") ? "/returns" : "/"}">\${t.back}</a></main>\`, 500);
  }
});
const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
const date = (value: unknown) => typeof value === "string" && validDate(value) ? dateFormat.format(new Date(value + "T00:00:00Z")) : "—";
const period = (from: unknown, until: unknown) => typeof from === "string" && typeof until === "string" && validDate(from) && validDate(until) && from <= until
  ? dateFormat.formatRange(new Date(from + "T00:00:00Z"), new Date(until + "T00:00:00Z")) : date(from) + "–" + date(until);
function validDate(value: string) {
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function page(raw: string | undefined) {
  const n = Number(raw ?? "0");
  return Number.isSafeInteger(n) && n >= 0 && n <= 100000 ? n : null;
}
function errorText(code: string | undefined) {
  return code === "unique" ? t.unavailable : code === "record_changed" ? t.changed : code === "INVALID" || code === "check" ? t.invalid : code ? t.failed : "";
}
app.get("/", { title: ${JSON.stringify(resolved.t.mine)}, audience: "owner-data" }, async c => {
  if (!c.user?.groupIds.some(id => borrowerGroupIds.includes(id))) return c.json({ error: t.denied }, 403);
  const offset = page(c.req.query("offset"));
  const itemsOffset = page(c.req.query("items"));
  if (offset === null || itemsOffset === null) return c.json({ error: t.invalidPage }, 400);
  const { data: loans } = await owner.v2.records.list({ table: "ausleihen", filters: [{ field: "person", in: ["account:" + c.user!.id] }], limit: 50, offset });
  const { data: items } = await owner.v2.records.list({ table: "gegenstaende", limit: 50, offset: itemsOffset });
  const { data: taken } = items.rows.length ? await owner.v2.records.list({ table: "ausleihen", filters: [{ field: "gegenstand", in: items.rows.map(row => Number(row.id)) }, { field: "zurueck_am", in: [null] }], limit: 50 }) : { data: { rows: [] } };
  const available = items.rows.filter(item => !taken.rows.some(loan => loan.gegenstand === item.id));
  const moreItems = itemsOffset + 50 < items.matching && itemsOffset + 50 <= 100000;
  const key = c.req.query("key") ?? crypto.randomUUID();
  const item = c.req.query("item") ?? "";
  const error = errorText(c.req.query("error"));
  return html\`<style>.inventory-loans{table-layout:fixed}.inventory-loans th,.inventory-loans td{white-space:normal;overflow-wrap:anywhere;vertical-align:top}.inventory-loans td{padding-top:12px;padding-bottom:12px}.inventory-return{display:block;margin-top:4px}</style><title>\${t.mine}</title><main class="page"><h1>\${t.mine}</h1><p>\${t.intro}</p>
    \${error ? html\`<p class="notice" data-tone="bad" role="alert">\${error}</p>\` : c.req.query("saved") ? html\`<p class="notice" data-tone="ok">\${t.saved}</p>\` : ""}
    <section class="section"><h2>\${t.loans}</h2>
      \${loans.rows.length ? html\`<table class="table inventory-loans"><thead><tr><th scope="col">\${t.item}</th><th scope="col">\${t.period}</th></tr></thead><tbody>
        \${loans.rows.map(row => html\`<tr><td>\${loans.titles.gegenstand?.[String(row.gegenstand)] ?? "—"}<span class="inventory-return muted">\${row.zurueck_am ? t.returned.replace("{date}", date(row.zurueck_am)) : t.open}</span></td><td>\${period(row.von, row.bis)}</td></tr>\`)}</tbody></table>\` : html\`<p class="muted">\${t.empty}</p>\`}
      <nav class="row" aria-label="\${t.loanPages}">\${offset > 0 ? html\`<a class="btn" href="/?offset=\${Math.max(0,offset-50)}&items=\${itemsOffset}">\${t.previous}</a>\` : ""}\${offset + 50 < loans.matching && offset + 50 <= 100000 ? html\`<a class="btn" href="/?offset=\${offset+50}&items=\${itemsOffset}">\${t.next}</a>\` : ""}</nav>
    </section>
    <section class="section"><h2>\${t.borrow}</h2><p class="muted">\${t.availabilityHint}</p>
      \${available.length ? html\`<form method="post" action="/borrow"><input type="hidden" name="key" value="\${key}"><input type="hidden" name="items" value="\${itemsOffset}">
        <label class="field"><span>\${t.item}</span><select name="item" required><option value="">\${t.choose}</option>\${available.map(row => html\`<option value="\${String(row.id)}" \${String(row.id) === item ? "selected" : ""}>\${String(row.name)}\${typeof row.standort === "string" ? " · " + row.standort : ""}</option>\`)}</select></label>
        <div class="row"><label class="field"><span>\${t.from}</span><input type="date" name="from" value="\${c.req.query("from") ?? ""}" required></label><label class="field"><span>\${t.until}</span><input type="date" name="until" value="\${c.req.query("until") ?? ""}" required></label></div>
        <button class="btn primary">\${t.borrowAction}</button></form>\` : html\`<p class="notice" data-tone="info">\${moreItems ? t.noItemsOnPage : t.noItems}</p>\`}
      <nav class="row" aria-label="\${t.itemPages}">\${itemsOffset > 0 ? html\`<a class="btn" href="/?offset=\${offset}&items=\${Math.max(0,itemsOffset-50)}">\${t.previous}</a>\` : ""}\${moreItems ? html\`<a class="btn" href="/?offset=\${offset}&items=\${itemsOffset+50}">\${t.next}</a>\` : ""}</nav>
    </section></main>\`;
});
app.post("/borrow", { title: ${JSON.stringify(resolved.t.borrow)} }, async c => {
  if (!c.user?.groupIds.some(id => borrowerGroupIds.includes(id))) return c.json({ error: t.denied }, 403);
  const form = await c.req.formData();
  const item = String(form.get("item") ?? ""), from = String(form.get("from") ?? ""), until = String(form.get("until") ?? ""), key = String(form.get("key") ?? "");
  const back = new URLSearchParams({ item, from, until, key, items: String(page(String(form.get("items") ?? "0")) ?? 0) });
  if (!/^[1-9][0-9]{0,15}$/.test(item) || !Number.isSafeInteger(Number(item)) || !validDate(from) || !validDate(until) || until < from || !/^[0-9a-f-]{36}$/.test(key)) {
    back.set("error", "INVALID"); return c.redirect("/?" + back);
  }
  try {
    await owner.v2.record.create({ table: "ausleihen", values: { gegenstand: Number(item), person: "account:" + c.user!.id, von: from, bis: until }, idempotencyKey: "inventory-loan:" + c.user!.id + ":" + key });
    return c.redirect("/?saved=1");
  } catch (error) {
    if (!(error instanceof CodeError)) throw error;
    if (error.status === 403 || error.status === 404) return c.json({ error: t.denied }, error.status);
    back.set("error", error.code); return c.redirect("/?" + back);
  }
});
app.get("/returns", { title: ${JSON.stringify(resolved.t.desk)} }, async c => {
  if (!c.user?.groupIds.some(id => deskGroupIds.includes(id))) return c.json({ error: t.denied }, 403);
  const offset = page(c.req.query("offset"));
  if (offset === null) return c.json({ error: t.invalidPage }, 400);
  const { data } = await owner.v2.records.list({ table: "ausleihen", filters: [{ field: "zurueck_am", in: [null] }], limit: 50, offset });
  const error = errorText(c.req.query("error"));
  return html\`<style>@media(min-width:40rem){form.row>.field{flex:0 1 14rem}}</style><title>\${t.desk}</title><main class="page"><h1>\${t.desk}</h1><p>\${t.deskIntro}</p>
    \${error ? html\`<p class="notice" data-tone="bad" role="alert">\${error}</p>\` : c.req.query("saved") ? html\`<p class="notice" data-tone="ok">\${t.returnSaved}</p>\` : ""}
    \${data.rows.length ? data.rows.map(row => html\`<section class="section"><h2>\${data.titles.gegenstand?.[String(row.gegenstand)] ?? "—"}</h2>
      <p>\${t.loanSentence.replace("{person}", () => data.people[String(row.person)]?.name ?? t.unknownPerson).replace("{period}", period(row.von, row.bis))}</p>
      <form class="row" method="post" action="/returns/\${String(row.id)}"><input type="hidden" name="revision" value="\${String(row.revision)}"><input type="hidden" name="offset" value="\${offset}"><label class="field"><span>\${t.returnedOn}</span><input type="date" name="returned" min="\${String(row.von)}" value="\${c.req.query("returned") ?? ""}" required></label><button class="btn primary">\${t.returnAction}</button></form></section>\`) : html\`<p class="notice" data-tone="info">\${t.noReturns}</p>\`}
    <nav class="row" aria-label="\${t.loanPages}">\${offset > 0 ? html\`<a class="btn" href="/returns?offset=\${Math.max(0,offset-50)}">\${t.previous}</a>\` : ""}\${offset + 50 < data.matching && offset + 50 <= 100000 ? html\`<a class="btn" href="/returns?offset=\${offset+50}">\${t.next}</a>\` : ""}</nav></main>\`;
});
app.post("/returns/:record", { title: ${JSON.stringify(resolved.t.returnAction)} }, async c => {
  if (!c.user?.groupIds.some(id => deskGroupIds.includes(id))) return c.json({ error: t.denied }, 403);
  const form = await c.req.formData();
  const returned = String(form.get("returned") ?? ""), revision = Number(form.get("revision"));
  const back = new URLSearchParams({ returned, offset: String(page(String(form.get("offset") ?? "0")) ?? 0) });
  if (!validDate(returned) || !Number.isSafeInteger(revision) || revision < 0) { back.set("error", "INVALID"); return c.redirect("/returns?" + back); }
  try {
    const { data: { record } } = await owner.v2.record.read({ table: "ausleihen", record: c.req.param("record") });
    if (record.zurueck_am) return c.redirect("/returns?saved=1");
    if (returned < String(record.von)) { back.set("error", "INVALID"); return c.redirect("/returns?" + back); }
    await owner.v2.record.update({ table: "ausleihen", record: c.req.param("record"), revision, values: { zurueck_am: returned }, idempotencyKey: "inventory-return:" + c.req.param("record") + ":" + revision });
    return c.redirect("/returns?saved=1");
  } catch (error) {
    if (!(error instanceof CodeError)) throw error;
    if (error.status === 403 || error.status === 404) return c.json({ error: t.denied }, error.status);
    back.set("error", error.code); return c.redirect("/returns?" + back);
  }
});
export default app;
`;
}

export const inventoryReadme = (locale: string): string => messages.resolve([locale]).t.readme;
