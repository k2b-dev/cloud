import { i18n } from "@k2b/stdlib";
import { appointmentTexts } from "./termine-texts";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: "My bookings",
      intro: "Book a resource for yourself. Your bookings appear below.",
      create: "Book a resource",
      submit: "Book",
      resource: "Resource",
      choose: "Choose a resource",
      purpose: "Purpose",
      start: "Start",
      end: "End",
      kind: "Type",
      zone: "All times on this page use {zone}.",
      commitment: "The resource is reserved when the booking is saved. Overlapping bookings are refused.",
      mine: "Your bookings",
      period: "Period",
      empty: "You have no bookings yet.",
      noResources: "No resources on this page. Ask the base manager to add a resource.",
      previous: "Previous",
      next: "Next",
      resourcePages: "Resource pages",
      bookingPages: "Booking pages",
      saved: "Your booking is saved.",
      denied: "Ask the base manager to configure access to this page.",
      invalid:
        "Check the resource, purpose and times. The end must be after the start. Use an unambiguous time outside daylight saving changes.",
      conflict: "The resource is already booked for this period. Choose another period or resource.",
      failure: "Check bookings",
      failed: "The booking could not be confirmed. Check your current bookings before trying again.",
      back: "Back to bookings",
      invalidPage: "Invalid page",
      readme:
        "Books resources for signed-in people and lists only their own bookings.\n\nThe page shares data read by Code with the configured group, without giving visitors access to the base; administrator approval is required. Configure the page audience, grant the Code account Edit access to the base, approve and activate explicitly. The audience starts empty and admits nobody. Times default to the creator's or the Cloud's zone, named on the page; the manager can change the IANA time zone in the source. Ambiguous or nonexistent daylight saving times are refused. Grids checks the end is after the start and prevents overlapping bookings for the same resource, including concurrent submissions. Each list reads at most 50 rows per page. The handler assigns the signed-in person; visitors cannot book for somebody else. Existing bookings are managed in Grids. There is no public booking page or background automation.",
    },
    de: {
      title: "Meine Buchungen",
      intro: "Buche eine Ressource für dich. Deine Buchungen stehen darunter.",
      create: "Ressource buchen",
      submit: "Buchen",
      resource: "Ressource",
      choose: "Ressource wählen",
      purpose: "Zweck",
      start: "Beginn",
      end: "Ende",
      kind: "Art",
      zone: "Alle Zeiten auf dieser Seite gelten in {zone}.",
      commitment: "Mit dem Speichern ist die Ressource gebucht. Überschneidende Buchungen werden abgelehnt.",
      mine: "Deine Buchungen",
      period: "Zeitraum",
      empty: "Du hast noch keine Buchungen.",
      noResources: "Auf dieser Seite gibt es keine Ressourcen. Bitte die Base-Verwaltung, eine Ressource anzulegen.",
      previous: "Zurück",
      next: "Weiter",
      resourcePages: "Ressourcen blättern",
      bookingPages: "Buchungen blättern",
      saved: "Deine Buchung ist gespeichert.",
      denied: "Bitte die Base-Verwaltung, den Zugriff auf diese Seite einzurichten.",
      invalid:
        "Prüfe Ressource, Zweck und Termine. Das Ende muss nach dem Beginn liegen. Wähle eine eindeutige Uhrzeit außerhalb der Zeitumstellung.",
      conflict: "Die Ressource ist in diesem Zeitraum bereits gebucht. Wähle einen anderen Zeitraum oder eine andere Ressource.",
      failure: "Buchungen prüfen",
      failed: "Die Buchung konnte nicht bestätigt werden. Prüfe deine aktuellen Buchungen, bevor du es erneut versuchst.",
      back: "Zurück zu den Buchungen",
      invalidPage: "Ungültige Seite",
      readme:
        "Bucht Ressourcen für angemeldete Personen und zeigt nur deren eigene Buchungen.\n\nDie Seite zeigt von Code gelesene Daten nur der eingerichteten Gruppe, ohne ihr Zugriff auf die Base zu geben; dafür ist die Bestätigung durch einen Administrator nötig. Richte die Seitengruppe ein, gib dem Code-Konto Bearbeitungsrecht auf die Base und bestätige und aktiviere den Code ausdrücklich. Die Gruppenliste ist zunächst leer und lässt niemanden zu. Zeiten nutzen zunächst die Zeitzone der erstellenden Person oder der Cloud, die auf der Seite steht; die Verwaltung kann die IANA-Zeitzone im Code ändern. Doppelte oder fehlende Uhrzeiten bei der Zeitumstellung werden abgelehnt. Grids prüft, dass das Ende nach dem Beginn liegt, und verhindert überschneidende Buchungen derselben Ressource, auch bei gleichzeitigen Anfragen. Jede Liste liest höchstens 50 Zeilen pro Seite. Die Seite trägt die angemeldete Person ein; niemand kann für andere Personen buchen. Bestehende Buchungen werden in Grids verwaltet. Es gibt keine öffentliche Buchungsseite und keine Hintergrundautomation.",
    },
  },
});

/** Ordinary owner-bound Code: no activation, grant or audience is implicit. */
export function bookingSource(locale: string, timeZone: string): string {
  const resolved = messages.resolve([locale]);
  const labels = appointmentTexts(locale);
  return `import { app, owner, html, CodeError } from "@sdk";
import { dates } from "@k2b/stdlib";
const t = ${JSON.stringify(resolved.t)};
const locale = ${JSON.stringify(resolved.locale)};
const types = ${JSON.stringify([labels.meeting, labels.workshop, labels.maintenance, labels.external])};
// Set the page audience and IANA time zone before approving and enabling the page.
const allowedGroupIds: string[] = [];
const bookingTimeZone = ${JSON.stringify(timeZone)};
app.use(async (c, next) => {
  try { return await next(); }
  catch (error) {
    if (error instanceof CodeError && (error.status === 403 || error.status === 404)) return c.json({ error: t.denied }, error.status);
    return c.html(html\`<title>\${t.failure}</title><main class="page narrow"><h1>\${t.failure}</h1><p class="notice" data-tone="bad" role="alert">\${t.failed}</p><a class="btn" href="/">\${t.back}</a></main>\`, 500);
  }
});
function page(raw: string | undefined) {
  const n = Number(raw ?? "0");
  return Number.isSafeInteger(n) && n >= 0 && n <= 100000 ? n : null;
}
function instant(value: string) {
  if (!/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$/.test(value)) return null;
  try { return dates.zonedDateTimeToInstant(value, bookingTimeZone, { disambiguation: "reject" }).replace(".000Z", "Z"); }
  catch { return null; }
}
const format = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: bookingTimeZone });
function period(start: unknown, end: unknown) {
  const a = new Date(String(start)), b = new Date(String(end));
  return Number.isFinite(a.getTime()) && Number.isFinite(b.getTime()) ? format.formatRange(a, b) : "—";
}
app.get("/", { title: ${JSON.stringify(resolved.t.title)}, audience: "owner-data" }, async c => {
  if (!c.user?.groupIds.some(id => allowedGroupIds.includes(id))) return c.json({ error: t.denied }, 403);
  const offset = page(c.req.query("offset")), resourcesOffset = page(c.req.query("resources"));
  if (offset === null || resourcesOffset === null) return c.json({ error: t.invalidPage }, 400);
  const { data: bookings } = await owner.v2.records.list({ table: "buchungen", filters: [{ field: "person", in: ["account:" + c.user.id] }], sort: { field: "beginn", direction: "asc" }, limit: 50, offset });
  const { data: resources } = await owner.v2.records.list({ table: "ressourcen", sort: { field: "name", direction: "asc" }, limit: 50, offset: resourcesOffset });
  const key = c.req.query("key") ?? crypto.randomUUID();
  const error = c.req.query("error");
  const notice = error === "INVALID" || error === "check" ? t.invalid : error === "overlap" ? t.conflict : error ? t.failed : "";
  return html\`<style>.booking-table{table-layout:fixed}.booking-table td,.booking-table th{white-space:normal;overflow-wrap:anywhere;vertical-align:top}.booking-fact{display:block;margin-top:4px}.booking-dates{align-self:stretch}@media(min-width:40rem){.booking-dates>.field{flex:0 1 17rem}}</style><title>\${t.title}</title><main class="page"><h1>\${t.title}</h1><p>\${t.intro}</p><p class="muted">\${t.zone.replace("{zone}", bookingTimeZone)}</p>
    \${notice ? html\`<p class="notice" data-tone="bad" role="alert">\${notice}</p>\` : c.req.query("saved") ? html\`<p class="notice" data-tone="ok">\${t.saved}</p>\` : ""}
    <section class="section"><h2>\${t.create}</h2><p class="muted">\${t.commitment}</p>
    \${resources.rows.length ? html\`<form method="post" action="/book"><input type="hidden" name="key" value="\${key}"><input type="hidden" name="resources" value="\${resourcesOffset}">
      <label class="field"><span>\${t.resource}</span><select name="resource" required><option value="">\${t.choose}</option>\${resources.rows.map(row => html\`<option value="\${String(row.id)}" \${String(row.id) === c.req.query("resource") ? "selected" : ""}>\${String(row.name)}</option>\`)}</select></label>
      <label class="field"><span>\${t.purpose}</span><input name="purpose" maxlength="200" value="\${c.req.query("purpose") ?? ""}" required></label>
      <div class="row booking-dates"><label class="field"><span>\${t.start}</span><input type="datetime-local" name="start" value="\${c.req.query("start") ?? ""}" required></label><label class="field"><span>\${t.end}</span><input type="datetime-local" name="end" value="\${c.req.query("end") ?? ""}" required></label></div>
      <label class="field"><span>\${t.kind}</span><select name="kind" required>\${types.map(type => html\`<option \${type === c.req.query("kind") ? "selected" : ""}>\${type}</option>\`)}</select></label>
      <button class="btn primary">\${t.submit}</button></form>\` : html\`<p class="notice" data-tone="info">\${t.noResources}</p>\`}
      <nav class="row" aria-label="\${t.resourcePages}">\${resourcesOffset > 0 ? html\`<a class="btn" href="/?resources=\${Math.max(0,resourcesOffset-50)}&offset=\${offset}">\${t.previous}</a>\` : ""}\${resourcesOffset + 50 < resources.matching && resourcesOffset + 50 <= 100000 ? html\`<a class="btn" href="/?resources=\${resourcesOffset+50}&offset=\${offset}">\${t.next}</a>\` : ""}</nav>
    </section><section class="section"><h2>\${t.mine}</h2>
      \${bookings.rows.length ? html\`<table class="table booking-table"><thead><tr><th scope="col">\${t.resource}</th><th scope="col">\${t.period}</th></tr></thead><tbody>\${bookings.rows.map(row => html\`<tr><td>\${bookings.titles.ressource?.[String(row.ressource)] ?? "—"}<span class="booking-fact muted">\${String(row.zweck)}</span></td><td>\${period(row.beginn, row.ende)}</td></tr>\`)}</tbody></table>\` : html\`<p class="muted">\${t.empty}</p>\`}
      <nav class="row" aria-label="\${t.bookingPages}">\${offset > 0 ? html\`<a class="btn" href="/?offset=\${Math.max(0,offset-50)}&resources=\${resourcesOffset}">\${t.previous}</a>\` : ""}\${offset + 50 < bookings.matching && offset + 50 <= 100000 ? html\`<a class="btn" href="/?offset=\${offset+50}&resources=\${resourcesOffset}">\${t.next}</a>\` : ""}</nav>
    </section></main>\`;
});
app.post("/book", { title: ${JSON.stringify(resolved.t.create)} }, async c => {
  if (!c.user?.groupIds.some(id => allowedGroupIds.includes(id))) return c.json({ error: t.denied }, 403);
  const form = await c.req.formData();
  const resource = String(form.get("resource") ?? ""), purpose = String(form.get("purpose") ?? "").trim();
  const start = String(form.get("start") ?? ""), end = String(form.get("end") ?? ""), kind = String(form.get("kind") ?? ""), key = String(form.get("key") ?? "");
  const back = new URLSearchParams({ resource: resource.slice(0,16), purpose: purpose.slice(0,200), start: start.slice(0,16), end: end.slice(0,16), kind: types.includes(kind) ? kind : "", key: /^[0-9a-f-]{36}$/.test(key) ? key : crypto.randomUUID(), resources: String(page(String(form.get("resources") ?? "0")) ?? 0) });
  const a = instant(start), b = instant(end);
  if (!/^[1-9][0-9]{0,15}$/.test(resource) || !Number.isSafeInteger(Number(resource)) || !purpose || purpose.length > 200 || !types.includes(kind) || !a || !b || b <= a || !/^[0-9a-f-]{36}$/.test(key)) {
    back.set("error", "INVALID"); return c.redirect("/?" + back);
  }
  try {
    await owner.v2.record.create({ table: "buchungen", values: { ressource: Number(resource), zweck: purpose, beginn: a, ende: b, art: kind, person: "account:" + c.user.id }, idempotencyKey: "booking:" + c.user.id + ":" + key });
    return c.redirect("/?saved=1");
  } catch (error) {
    if (!(error instanceof CodeError)) throw error;
    if (error.status === 403 || error.status === 404) return c.json({ error: t.denied }, error.status);
    if (error.code !== "overlap" && error.code !== "check" && error.code !== "reference") throw error;
    back.set("error", error.code === "reference" ? "INVALID" : error.code); return c.redirect("/?" + back);
  }
});
export default app;
`;
}

export const bookingReadme = (locale: string): string => messages.resolve([locale]).t.readme;
