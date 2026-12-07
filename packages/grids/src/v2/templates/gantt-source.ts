import { i18n } from "@k2b/stdlib";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: "Project timeline",
      intro: "See task dates and dependencies for a project. Edit tasks in Grids.",
      project: "Project",
      show: "Show project",
      projects: "Browse projects",
      tasks: "Tasks",
      taskPages: "Browse tasks",
      dependencyPages: "Browse dependencies",
      dependencies: "Dependencies of these tasks",
      dependency: "{after} depends on {before}.",
      noDependencies: "No dependencies are recorded for these tasks on this page.",
      noProjects: "There are no projects on this page. Add a project in Grids.",
      noTasks: "This project has no tasks on this page.",
      undated: "No complete period recorded.",
      range: "The timeline covers the dated tasks on this page.",
      previous: "Previous",
      next: "Next",
      denied: "Ask the base manager to configure access to this page. You also need Read access to the base.",
      notFound: "This project is not on the selected project page. Choose a project from the list.",
      invalid: "The page address is invalid. Choose a project again.",
      failure: "Project timeline unavailable",
      failed: "The project could not be loaded. Try again.",
      back: "Choose a project",
      unknown: "Unnamed task",
      readme:
        "Shows project tasks as a timeline, with their dates, status and dependencies, for the configured group of base readers.\n\nConfigure the page's group, grant the Code account Read access to the base, approve and activate explicitly. The group list starts empty. Visitors also need Read access to the base: this page shows the whole selected project, not just their own tasks. It only reads data; tasks and dependencies are edited in Grids. Each project, task and dependency list reads at most 50 rows per page, with paging. The timeline's scale covers the dated tasks on the current page; tasks without both dates remain listed. Dependencies are shown as sentences for successors on the task page, including predecessors on other pages. It does not check cycles, calculate a critical path or move dates automatically. Archive imports neither activate Code nor grant access.",
    },
    de: {
      title: "Projektplan",
      intro: "Sieh Termine und Abhängigkeiten eines Projekts. Aufgaben bearbeitest du in Grids.",
      project: "Projekt",
      show: "Projekt anzeigen",
      projects: "Projekte blättern",
      tasks: "Aufgaben",
      taskPages: "Aufgaben blättern",
      dependencyPages: "Abhängigkeiten blättern",
      dependencies: "Abhängigkeiten dieser Aufgaben",
      dependency: "{after} hängt von {before} ab.",
      noDependencies: "Für diese Aufgaben stehen auf dieser Seite keine Abhängigkeiten.",
      noProjects: "Auf dieser Seite stehen keine Projekte. Lege ein Projekt in Grids an.",
      noTasks: "Für dieses Projekt stehen auf dieser Seite keine Aufgaben.",
      undated: "Noch kein vollständiger Zeitraum eingetragen.",
      range: "Die Zeitachse umfasst die Aufgaben mit Terminen auf dieser Seite.",
      previous: "Zurück",
      next: "Weiter",
      denied: "Bitte die Base-Verwaltung, den Zugriff auf diese Seite einzurichten. Du brauchst außerdem Leserecht auf die Base.",
      notFound: "Dieses Projekt steht nicht auf der gewählten Projektseite. Wähle ein Projekt aus der Liste.",
      invalid: "Die Seitenadresse ist ungültig. Wähle erneut ein Projekt.",
      failure: "Projektplan nicht verfügbar",
      failed: "Das Projekt konnte nicht geladen werden. Versuche es erneut.",
      back: "Projekt wählen",
      unknown: "Aufgabe ohne Namen",
      readme:
        "Zeigt Aufgaben eines Projekts als Zeitplan mit Terminen, Status und Abhängigkeiten für die eingerichtete Gruppe mit Leserecht auf die Base.\n\nRichte die Seitengruppe ein, gib dem Code-Konto Leserecht auf die Base und bestätige und aktiviere den Code ausdrücklich. Die Gruppenliste ist zunächst leer. Besuchende brauchen ebenfalls Leserecht auf die Base: Die Seite zeigt das gesamte gewählte Projekt und nicht nur ihre eigenen Aufgaben. Sie liest ausschließlich Daten; Aufgaben und Abhängigkeiten werden in Grids bearbeitet. Jede Projekt-, Aufgaben- und Abhängigkeitsliste liest höchstens 50 Zeilen pro Seite und lässt sich blättern. Die Zeitachse umfasst die Aufgaben mit Terminen auf der aktuellen Seite; Aufgaben ohne beide Termine bleiben in der Liste. Abhängigkeiten stehen als Sätze bei Nachfolgern auf der Aufgabenseite, auch wenn ihre Vorgänger auf anderen Seiten stehen. Die Seite prüft keine Zyklen, berechnet keinen kritischen Pfad und verschiebt keine Termine automatisch. Ein Archivimport aktiviert keinen Code und vergibt keine Rechte.",
    },
  },
});

export const ganttReadme = (locale: string): string => messages.resolve([locale]).t.readme;

/** Ordinary, read-only owner-bound Code. Group membership never replaces the base's Read grant. */
export function ganttSource(locale: string): string {
  const resolved = messages.resolve([locale]);
  return `import { app, owner, html, CodeError } from "@sdk";
const t = ${JSON.stringify(resolved.t)};
const locale = ${JSON.stringify(resolved.locale)};
// Set the page audience before approving and enabling the page.
const allowedGroupIds: string[] = [];
app.use(async (c, next) => {
  try { return await next(); }
  catch (error) {
    const status = error instanceof CodeError && (error.status === 403 || error.status === 404) ? error.status : 500;
    return c.html(html\`<title>\${t.failure}</title><main class="page narrow"><h1>\${t.failure}</h1><p class="notice" data-tone="bad" role="alert">\${status === 500 ? t.failed : t.denied}</p><a class="btn" href="/">\${t.back}</a></main>\`, status);
  }
});
function page(raw: string | undefined) {
  const n = Number(raw ?? "0");
  return Number.isSafeInteger(n) && n >= 0 && n <= 100000 ? n : null;
}
function day(value: unknown) {
  if (typeof value !== "string" || !/^\\d{4}-\\d{2}-\\d{2}$/.test(value)) return null;
  const n = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(n) ? n : null;
}
const format = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
function period(start: unknown, end: unknown) {
  const a = day(start), b = day(end);
  return a !== null && b !== null ? format.formatRange(new Date(a), new Date(b)) : t.undated;
}
app.get("/", { title: ${JSON.stringify(resolved.t.title)} }, async c => {
  if (!c.user?.groupIds.some(id => allowedGroupIds.includes(id))) return c.json({ error: t.denied }, 403);
  const offset = page(c.req.query("offset")), projectOffset = page(c.req.query("projects")), dependencyOffset = page(c.req.query("dependencies"));
  const requested = c.req.query("project");
  if (offset === null || projectOffset === null || dependencyOffset === null || (requested !== undefined && !/^[1-9][0-9]{0,15}$/.test(requested))) return c.json({ error: t.invalid }, 400);
  const { data: projects } = await owner.v2.records.list({ table: "projekte", sort: { field: "name", direction: "asc" }, limit: 50, offset: projectOffset });
  const project = requested ? projects.rows.find(row => String(row.id) === requested) : projects.rows[0];
  if (requested && !project) return c.html(html\`<title>\${t.title}</title><main class="page narrow"><h1>\${t.title}</h1><p class="notice" role="alert">\${t.notFound}</p><a class="btn" href="/?projects=\${projectOffset}">\${t.back}</a></main>\`, 404);
  const empty: Awaited<ReturnType<typeof owner.v2.records.list>>["data"] = { rows: [], matching: 0, total: 0, titles: {}, people: {} };
  const { data: tasks } = project ? await owner.v2.records.list({ table: "aufgaben", filters: [{ field: "projekt", in: [Number(project.id)] }], sort: { field: "start", direction: "asc" }, limit: 50, offset }) : { data: empty };
  const { data: dependencies } = tasks.rows.length ? await owner.v2.records.list({ table: "abhaengigkeiten", filters: [{ field: "nachfolger", in: tasks.rows.map(row => Number(row.id)) }], sort: { field: "id", direction: "asc" }, limit: 50, offset: dependencyOffset }) : { data: empty };
  const dated = tasks.rows.flatMap(row => { const start = day(row.start), end = day(row.faellig); return start !== null && end !== null && end >= start ? [{ start, end }] : []; });
  const first = dated.length ? Math.min(...dated.map(row => row.start)) : 0;
  const last = dated.length ? Math.max(...dated.map(row => row.end)) : 0;
  const span = last - first + 86400000;
  const link = (at: number, deps = 0) => "/?" + new URLSearchParams({ project: String(project?.id ?? ""), projects: String(projectOffset), offset: String(at), dependencies: String(deps) });
  return html\`<style>.gantt-picker{width:100%;max-width:30rem;min-width:0}.gantt-picker select{min-width:0;max-width:100%}.gantt-list{list-style:none;padding:0;margin:0}.gantt-task{display:grid;grid-template-columns:minmax(0,18rem) minmax(0,1fr);gap:1.5rem;padding:1rem 0;border-bottom:var(--k2-hairline);align-items:center}.gantt-name{min-width:0;overflow-wrap:anywhere}.gantt-name p{margin:.35rem 0 0}.gantt-track{height:1.5rem;background:var(--k2-canvas);border-radius:var(--k2-r-control);position:relative}.gantt-bar{display:block;position:absolute;top:0;height:100%;border-radius:var(--k2-r-control);background:var(--k2-blue)}.gantt-axis{display:flex;justify-content:space-between;gap:1rem;font-size:.875rem;margin:1rem 0 1rem 19.5rem}.gantt-dependencies{padding-left:1.25rem}.gantt-dependencies li{margin:.5rem 0;overflow-wrap:anywhere}@media(max-width:40rem){.gantt-task{grid-template-columns:minmax(0,1fr);gap:.75rem}.gantt-axis{margin-left:0}}</style><title>\${t.title}</title><main class="page"><h1>\${t.title}</h1><p>\${t.intro}</p>
  \${projects.rows.length ? html\`<form class="gantt-picker row" method="get" action="/"><input type="hidden" name="projects" value="\${projectOffset}"><label class="field"><span>\${t.project}</span><select name="project">\${projects.rows.map(row => html\`<option value="\${String(row.id)}" \${row.id === project?.id ? "selected" : ""}>\${String(row.name)}</option>\`)}</select></label><button class="btn">\${t.show}</button></form>\` : html\`<p class="notice">\${t.noProjects}</p>\`}
  <nav class="row" aria-label="\${t.projects}">\${projectOffset > 0 ? html\`<a class="btn" href="/?projects=\${Math.max(0,projectOffset-50)}">\${t.previous}</a>\` : ""}\${projectOffset+50 < projects.matching && projectOffset+50 <= 100000 ? html\`<a class="btn" href="/?projects=\${projectOffset+50}">\${t.next}</a>\` : ""}</nav>
  \${project ? html\`<section class="section"><h2>\${String(project.name)}</h2>\${dated.length ? html\`<p class="muted">\${t.range}</p><div class="gantt-axis" aria-hidden="true"><span>\${format.format(new Date(first))}</span><span>\${format.format(new Date(last))}</span></div>\` : ""}
  \${tasks.rows.length ? html\`<ol class="gantt-list" aria-label="\${t.tasks}">\${tasks.rows.map(row => {
    const start = day(row.start), end = day(row.faellig);
    const assignee = tasks.people[String(row.zustaendig)]?.name;
    return html\`<li class="gantt-task"><div class="gantt-name"><strong>\${String(row.name)}</strong><p>\${String(row.status)}\${assignee ? html\` · \${assignee}\` : ""}</p><p class="muted">\${period(row.start,row.faellig)}</p></div>\${start !== null && end !== null && end >= start ? html\`<div class="gantt-track" aria-hidden="true"><span class="gantt-bar" style="left:\${((start-first)/span*100).toFixed(4)}%;width:\${((end-start+86400000)/span*100).toFixed(4)}%"></span></div>\` : ""}</li>\`;
  })}</ol>\` : html\`<p class="muted">\${t.noTasks}</p>\`}
  <nav class="row" aria-label="\${t.taskPages}">\${offset > 0 ? html\`<a class="btn" href="\${link(Math.max(0,offset-50))}">\${t.previous}</a>\` : ""}\${offset+50 < tasks.matching && offset+50 <= 100000 ? html\`<a class="btn" href="\${link(offset+50)}">\${t.next}</a>\` : ""}</nav>
  <section class="section"><h3>\${t.dependencies}</h3>\${dependencies.rows.length ? html\`<ul class="gantt-dependencies">\${dependencies.rows.map(row => html\`<li>\${t.dependency.replace("{after}", dependencies.titles.nachfolger?.[String(row.nachfolger)] ?? t.unknown).replace("{before}", dependencies.titles.vorgaenger?.[String(row.vorgaenger)] ?? t.unknown)}</li>\`)}</ul>\` : html\`<p class="muted">\${t.noDependencies}</p>\`}
  <nav class="row" aria-label="\${t.dependencyPages}">\${dependencyOffset > 0 ? html\`<a class="btn" href="\${link(offset,Math.max(0,dependencyOffset-50))}">\${t.previous}</a>\` : ""}\${dependencyOffset+50 < dependencies.matching && dependencyOffset+50 <= 100000 ? html\`<a class="btn" href="\${link(offset,dependencyOffset+50)}">\${t.next}</a>\` : ""}</nav></section></section>\` : ""}</main>\`;
});
export default app;
`;
}
