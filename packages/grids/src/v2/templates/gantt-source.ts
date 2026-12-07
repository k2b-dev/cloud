import { i18n } from "@k2b/stdlib";
import { projectTexts } from "./projekte-texts";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: "Project timeline",
      intro: "Edit tasks in Grids.",
      project: "Project",
      show: "Show project",
      projects: "Browse projects",
      tasks: "Tasks",
      taskPages: "Browse tasks",
      dependencyPages: "Browse dependencies",
      dependencies: "Dependencies of these tasks",
      dependency: "{after} depends on {before}.",
      after: "after: {tasks}",
      today: "Today",
      noDependencies: "No dependencies are recorded for these tasks on this page.",
      noProjects: "There are no projects on this page. Add a project in Grids.",
      noTasks: "This project has no tasks on this page.",
      undated: "No complete period recorded.",
      invalidPeriod: "Invalid period",
      deletedPerson: "Deleted person",
      deletedGroup: "Deleted group",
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
        "Shows project tasks as a timeline, with their dates, status and dependencies, for the configured group of base readers.\n\nConfigure the page's group, grant the Code account Read access to the base, approve and activate explicitly. The group list starts empty. Visitors also need Read access to the base: this page shows the whole selected project, not just their own tasks. It only reads data; tasks and dependencies are edited in Grids. Each project, task and dependency list reads at most 50 rows per page, with paging. The timeline's scale covers the dated tasks on the current page; tasks without both dates remain listed. The grid adapts to the available track width: days, weeks or months, with fewer labels on a phone. Only the day grid shades weekends. A line marks today in the visitor’s time zone when it is in range. Status remains a word and also changes the bar tone or outline. Dependencies are shown as sentences for successors on the task page, including predecessors on other pages. It does not check cycles, calculate a critical path or move dates automatically. Archive imports neither activate Code nor grant access.",
    },
    de: {
      title: "Projektplan",
      intro: "Aufgaben bearbeitest du in Grids.",
      project: "Projekt",
      show: "Projekt anzeigen",
      projects: "Projekte blättern",
      tasks: "Aufgaben",
      taskPages: "Aufgaben blättern",
      dependencyPages: "Abhängigkeiten blättern",
      dependencies: "Abhängigkeiten dieser Aufgaben",
      dependency: "{after} hängt von {before} ab.",
      after: "nach: {tasks}",
      today: "Heute",
      noDependencies: "Für diese Aufgaben stehen auf dieser Seite keine Abhängigkeiten.",
      noProjects: "Auf dieser Seite stehen keine Projekte. Lege ein Projekt in Grids an.",
      noTasks: "Für dieses Projekt stehen auf dieser Seite keine Aufgaben.",
      undated: "Noch kein vollständiger Zeitraum eingetragen.",
      invalidPeriod: "Zeitraum ungültig",
      deletedPerson: "Gelöschte Person",
      deletedGroup: "Gelöschte Gruppe",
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
        "Zeigt Aufgaben eines Projekts als Zeitplan mit Terminen, Status und Abhängigkeiten für die eingerichtete Gruppe mit Leserecht auf die Base.\n\nRichte die Seitengruppe ein, gib dem Code-Konto Leserecht auf die Base und bestätige und aktiviere den Code ausdrücklich. Die Gruppenliste ist zunächst leer. Besuchende brauchen ebenfalls Leserecht auf die Base: Die Seite zeigt das gesamte gewählte Projekt und nicht nur ihre eigenen Aufgaben. Sie liest ausschließlich Daten; Aufgaben und Abhängigkeiten werden in Grids bearbeitet. Jede Projekt-, Aufgaben- und Abhängigkeitsliste liest höchstens 50 Zeilen pro Seite und lässt sich blättern. Die Zeitachse umfasst die Aufgaben mit Terminen auf der aktuellen Seite; Aufgaben ohne beide Termine bleiben in der Liste. Das Raster passt sich der verfügbaren Breite an: Tage, Wochen oder Monate, auf dem Telefon mit weniger Beschriftungen. Nur das Tagesraster hinterlegt Wochenenden. Eine Linie markiert heute in der Zeitzone der Besuchenden, wenn es im Zeitraum liegt. Der Status bleibt als Wort stehen und unterscheidet zusätzlich Farbe oder Umriss des Balkens. Abhängigkeiten stehen als Sätze bei Nachfolgern auf der Aufgabenseite, auch wenn ihre Vorgänger auf anderen Seiten stehen. Die Seite prüft keine Zyklen, berechnet keinen kritischen Pfad und verschiebt keine Termine automatisch. Ein Archivimport aktiviert keinen Code und vergibt keine Rechte.",
    },
  },
});

export const ganttReadme = (locale: string): string => messages.resolve([locale]).t.readme;

/** Ordinary, read-only owner-bound Code. Group membership never replaces the base's Read grant. */
export function ganttSource(locale: string): string {
  const resolved = messages.resolve([locale]);
  const { done, active } = projectTexts(locale);
  return `import { app, owner, html, CodeError } from "@sdk";
const t = ${JSON.stringify(resolved.t)};
const locale = ${JSON.stringify(resolved.locale)};
const statuses = ${JSON.stringify({ done, active })};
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
  return a !== null && b !== null ? b < a ? t.invalidPeriod : format.formatRange(new Date(a), new Date(b)) : t.undated;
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
  const days = span / 86400000;
  const weekend = new Date(first).getUTCDay() === 0 ? -1 : 6 - new Date(first).getUTCDay();
  const today = day(new Intl.DateTimeFormat("en-CA", { timeZone: c.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()));
  const showToday = dated.length > 0 && today !== null && today >= first && today <= last;
  const tickFormat = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", timeZone: "UTC" });
  const weekFormat = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" });
  const monthFormat = new Intl.DateTimeFormat(locale, { month: "short", year: "numeric", timeZone: "UTC" });
  // Container queries measure each actual track: 24px per day or 48px per week
  // leaves the grid readable. The coarser mode needs no page scripts or extra approval.
  const dayWidth = days * 24, weekWidth = days / 7 * 48;
  function ticks(count: number, wideLimit = 14, phoneLimit = 4) {
    const wideStep = Math.max(1,Math.ceil(count / wideLimit)), phoneStep = Math.max(1,Math.ceil(count / phoneLimit));
    const indices = new Set<number>();
    for (let i = 0; i < count; i += wideStep) indices.add(i);
    for (let i = 0; i < count; i += phoneStep) indices.add(i);
    return [...indices].sort((a,b) => a-b).map(index => ({ index, wide: index % wideStep === 0, phone: index % phoneStep === 0 }));
  }
  const monday = (8 - new Date(first).getUTCDay()) % 7;
  const dayTicks = ticks(days);
  // A final partial week has no room for an inset label. Its boundary stays visible.
  const weekTicks = ticks(Math.max(0,Math.floor((days-monday)/7)),10);
  const firstMonth = new Date(first).getUTCFullYear() * 12 + new Date(first).getUTCMonth();
  const monthCount = new Date(last).getUTCFullYear() * 12 + new Date(last).getUTCMonth() - firstMonth + 1;
  // At most 60 calendar boundaries, even across thousands of years.
  const monthStep = Math.max(1,Math.ceil(monthCount / 60));
  const months = Array.from({ length: Math.ceil(monthCount/monthStep) }, (_,index) => {
    const month = firstMonth + index * monthStep;
    const date = new Date(first);
    date.setUTCFullYear(Math.floor(month/12),month%12,1);
    return Math.max(first,date.getTime());
  });
  const monthTicks = ticks(months.length,8,3);
  const monthLabels = new Map<string,{ id: number; at: number; text: string }>();
  let monthLabelCss = "";
  const monthSelector = ".gantt-ticks[data-scale=month] .gantt-tick";
  // Onest meta is 12px: reserve 8px per character plus inset/gap. The browser
  // guard checks that this budget contains the rendered labels in both locales.
  const labelBudget = (text: string) => Array.from(text).length * 8 + 8;
  for (const mode of ["wide","phone"] as const) {
    const candidates = monthTicks.filter(tick => tick[mode]);
    const slots = candidates.map((tick,index) => {
      const date = new Date(months[tick.index]);
      const next = candidates[index+1];
      const full = monthFormat.format(date);
      const short = monthFormat.formatToParts(date).find(part => part.type === "month")?.value ?? "";
      return { index: tick.index, year: date.getUTCFullYear(), full, short,
        space: ((next ? months[next.index] : first+span)-months[tick.index])/span };
    });
    // Each threshold changes whether a complete label fits before the next
    // candidate or the end. Hidden first/last partial months keep their grid line.
    const thresholds = [...new Set([0,...slots.flatMap(slot => [labelBudget(slot.full)/slot.space,labelBudget(slot.short)/slot.space])])].sort((a,b) => a-b);
    for (const width of thresholds) {
      let previousYear: number | undefined;
      const selectors: string[] = [];
      for (const slot of slots) {
        const text = previousYear === slot.year ? slot.short : slot.full;
        if (width*slot.space + 0.000001 < labelBudget(text)) continue;
        previousYear = slot.year;
        const key = slot.index + ":" + text;
        let label = monthLabels.get(key);
        if (!label) {
          label = { id: monthLabels.size, at: (months[slot.index]-first)*100/span, text };
          monthLabels.set(key,label);
        }
        selectors.push(".gantt-ticks[data-scale=month] .gantt-month-" + label.id);
      }
      monthLabelCss += "@container gantt (" + (mode === "wide" ? "min" : "max") + "-width:42rem) and (min-width:" + width + "px){" + monthSelector + "{display:none}" + (selectors.length ? selectors.join(",") + "{display:block}" : "") + "}";
    }
  }

  function labelAt(at: number, first: boolean, edge = 3) {
    return first ? at + "%" : "clamp(" + edge + "rem," + at + "%,calc(100% - " + edge + "rem))";
  }
  const monthGrid = "linear-gradient(to right,transparent," + months.flatMap(date => {
    const at = (date-first)*100/span;
    return ["transparent " + at + "%", "var(--k2-line) " + at + "%", "var(--k2-line) calc(" + at + "% + 1px)", "transparent calc(" + at + "% + 1px)"];
  }).join(",") + ",transparent)";
  const link = (at: number, deps = 0) => "/?" + new URLSearchParams({ project: String(project?.id ?? ""), projects: String(projectOffset), offset: String(at), dependencies: String(deps) });
  return html\`<style>
.gantt-picker{width:100%;max-width:30rem;min-width:0}.gantt-picker select{min-width:0;max-width:100%}
.gantt-list{list-style:none;padding:0;margin:0}.gantt-task{display:grid;grid-template-columns:minmax(0,18rem) minmax(0,1fr);gap:1.5rem;border-bottom:var(--k2-hairline);align-items:stretch}
.gantt-name{min-width:0;overflow-wrap:anywhere;padding:1rem 0}.gantt-name p{margin:.35rem 0 0}
.gantt-calendar{position:relative;container-type:inline-size;container-name:gantt}
.gantt-grid,.gantt-ticks{position:absolute;inset:0;pointer-events:none}.gantt-grid[data-scale=month]{background-image:var(--gantt-month-grid)}
.gantt-grid[data-scale=week]{background-image:repeating-linear-gradient(to right,var(--k2-line) var(--gantt-monday),var(--k2-line) calc(var(--gantt-monday) + 1px),transparent calc(var(--gantt-monday) + 1px),transparent calc(var(--gantt-monday) + var(--gantt-day)*7))}
.gantt-grid[data-scale=day]{background-image:repeating-linear-gradient(to right,var(--k2-line) 0,var(--k2-line) 1px,transparent 1px,transparent var(--gantt-day)),repeating-linear-gradient(to right,transparent var(--gantt-week-start),transparent var(--gantt-weekend),var(--k2-canvas) var(--gantt-weekend),var(--k2-canvas) var(--gantt-week-end))}
.gantt-calendar>[data-scale]{display:none}.gantt-calendar>[data-scale=month]{display:block}
@container gantt (min-width:\${weekWidth}px){.gantt-calendar>[data-scale=month]{display:none}.gantt-calendar>[data-scale=week]{display:block}}
@container gantt (min-width:\${dayWidth}px){.gantt-calendar>[data-scale=week],.gantt-calendar>[data-scale=month]{display:none}.gantt-calendar>[data-scale=day]{display:block}}
.gantt-track{min-height:3rem}.gantt-bar{display:block;position:absolute;top:50%;transform:translateY(-50%);height:1.25rem;min-width:4px;max-width:100%;box-sizing:border-box;border:2px solid var(--k2-muted);border-radius:var(--k2-r-control)}
.gantt-bar[data-status=active]{background:var(--k2-blue);border-color:var(--k2-blue)}.gantt-bar[data-status=done]{background:var(--k2-subtle);border-color:var(--k2-subtle)}
.gantt-axis{height:2.75rem;margin:1rem 0 0 19.5rem;border-bottom:var(--k2-hairline)}.gantt-tick{position:absolute;top:.75rem;transform:translateX(-50%);font:var(--k2-t-meta);white-space:nowrap;color:var(--k2-muted)}.gantt-tick[data-wide=false]{display:none}
.gantt-tick:first-child,.gantt-ticks[data-scale=week]>.gantt-tick,.gantt-ticks[data-scale=month]>.gantt-tick{transform:none}
@container gantt (max-width:42rem){.gantt-tick{display:none}.gantt-tick[data-phone=true]{display:block}}
.gantt-ticks[data-scale=month] .gantt-tick{display:none}\${monthLabelCss}
.gantt-calendar[data-today=true]::after{content:"";position:absolute;top:0;bottom:0;left:var(--gantt-today);width:1px;background:var(--k2-blue-ink);pointer-events:none}
.gantt-today{color:var(--k2-blue-ink)}.gantt-today::before{content:"";display:inline-block;height:.8em;border-left:2px solid var(--k2-blue-ink);margin-right:.5rem}
.gantt-dependencies{padding-left:1.25rem}.gantt-dependencies li{margin:.5rem 0;overflow-wrap:anywhere}
@media(max-width:40rem){.gantt-task{grid-template-columns:minmax(0,1fr);gap:0}.gantt-name{padding-bottom:.75rem}.gantt-track{margin-bottom:1rem}.gantt-axis{margin-left:0}}
</style><title>\${t.title}</title><main class="page"><h1>\${t.title}</h1><p>\${t.intro}</p>
  \${projects.rows.length ? html\`<form class="gantt-picker row" method="get" action="/"><input type="hidden" name="projects" value="\${projectOffset}"><label class="field"><span>\${t.project}</span><select name="project">\${projects.rows.map(row => html\`<option value="\${String(row.id)}" \${row.id === project?.id ? "selected" : ""}>\${String(row.name)}</option>\`)}</select></label><button class="btn">\${t.show}</button></form>\` : html\`<p class="notice">\${t.noProjects}</p>\`}
  <nav class="row" aria-label="\${t.projects}">\${projectOffset > 0 ? html\`<a class="btn" href="/?projects=\${Math.max(0,projectOffset-50)}">\${t.previous}</a>\` : ""}\${projectOffset+50 < projects.matching && projectOffset+50 <= 100000 ? html\`<a class="btn" href="/?projects=\${projectOffset+50}">\${t.next}</a>\` : ""}</nav>
  \${project ? html\`<section class="section" style="--gantt-month-grid:\${monthGrid};--gantt-monday:\${monday*100/days}%;--gantt-day:\${100/days}%;--gantt-week-start:\${(weekend-5)*100/days}%;--gantt-weekend:\${weekend*100/days}%;--gantt-week-end:\${(weekend+2)*100/days}%;--gantt-today:\${today === null ? 0 : (today-first)*100/span}%"><h2>\${String(project.name)}</h2>\${dated.length ? html\`<p class="muted">\${format.formatRange(new Date(first),new Date(last))}. \${t.range}</p>\${showToday ? html\`<p class="gantt-today">\${t.today}</p>\` : ""}<div class="gantt-axis gantt-calendar" data-today="\${showToday}" aria-hidden="true"><div class="gantt-grid" data-scale="day"></div><div class="gantt-grid" data-scale="week"></div><div class="gantt-grid" data-scale="month"></div><div class="gantt-ticks" data-scale="day">\${dayTicks.map(tick => html\`<span class="gantt-tick" data-wide="\${String(tick.wide)}" data-phone="\${String(tick.phone)}" style="left:\${labelAt((tick.index+.5)*100/days,tick.index === 0,2)}">\${tickFormat.format(new Date(first+tick.index*86400000))}</span>\`)}</div><div class="gantt-ticks" data-scale="week">\${weekTicks.map(tick => html\`<span class="gantt-tick" data-wide="\${String(tick.wide)}" data-phone="\${String(tick.phone)}" style="left:calc(\${(monday+tick.index*7)*100/days}% + .25rem)">\${weekFormat.format(new Date(first+(monday+tick.index*7)*86400000))}</span>\`)}</div><div class="gantt-ticks" data-scale="month">\${[...monthLabels.values()].sort((a,b) => a.at-b.at).map(label => html\`<span class="gantt-tick gantt-month-\${label.id}" style="left:calc(\${label.at}% + .25rem)">\${label.text}</span>\`)}</div></div>\` : ""}
  \${tasks.rows.length ? html\`<ol class="gantt-list" aria-label="\${t.tasks}">\${tasks.rows.map(row => {
    const start = day(row.start), end = day(row.faellig);
    const personId = typeof row.zustaendig === "string" ? row.zustaendig : "";
    const knownPerson = tasks.people[personId]?.name;
    const assignee = !personId ? "" : knownPerson && knownPerson !== personId ? knownPerson : personId.startsWith("group:") ? t.deletedGroup : t.deletedPerson;
    const before = dependencies.rows.filter(dependency => Number(dependency.nachfolger) === Number(row.id)).map(dependency => dependencies.titles.vorgaenger?.[String(dependency.vorgaenger)] ?? t.unknown);
    const state = row.status === statuses.done ? "done" : row.status === statuses.active ? "active" : "planned";
    return html\`<li class="gantt-task"><div class="gantt-name"><strong>\${String(row.name)}</strong><p>\${String(row.status)}\${assignee ? html\` · \${assignee}\` : ""}</p><p class="muted">\${period(row.start,row.faellig)}</p>\${before.length ? html\`<p class="muted gantt-after">\${t.after.replace("{tasks}",() => before.join(", "))}</p>\` : ""}</div><div class="gantt-track gantt-calendar" data-today="\${showToday}" aria-hidden="true"><div class="gantt-grid" data-scale="day"></div><div class="gantt-grid" data-scale="week"></div><div class="gantt-grid" data-scale="month"></div>\${start !== null && end !== null && end >= start ? html\`<span class="gantt-bar" data-status="\${state}" style="left:min(\${((start-first)/span*100).toFixed(4)}%,calc(100% - 4px));width:\${((end-start+86400000)/span*100).toFixed(4)}%"></span>\` : ""}</div></li>\`;
  })}</ol>\` : html\`<p class="muted">\${t.noTasks}</p>\`}
  <nav class="row" aria-label="\${t.taskPages}">\${offset > 0 ? html\`<a class="btn" href="\${link(Math.max(0,offset-50))}">\${t.previous}</a>\` : ""}\${offset+50 < tasks.matching && offset+50 <= 100000 ? html\`<a class="btn" href="\${link(offset+50)}">\${t.next}</a>\` : ""}</nav>
  <section class="section"><h3>\${t.dependencies}</h3>\${dependencies.rows.length ? html\`<ul class="gantt-dependencies">\${dependencies.rows.map(row => html\`<li>\${t.dependency.replace(/\\{(after|before)\\}/g, (_match,key) => (key === "after" ? dependencies.titles.nachfolger?.[String(row.nachfolger)] : dependencies.titles.vorgaenger?.[String(row.vorgaenger)]) ?? t.unknown)}</li>\`)}</ul>\` : html\`<p class="muted">\${t.noDependencies}</p>\`}
  <nav class="row" aria-label="\${t.dependencyPages}">\${dependencyOffset > 0 ? html\`<a class="btn" href="\${link(offset,Math.max(0,dependencyOffset-50))}">\${t.previous}</a>\` : ""}\${dependencyOffset+50 < dependencies.matching && dependencyOffset+50 <= 100000 ? html\`<a class="btn" href="\${link(offset,dependencyOffset+50)}">\${t.next}</a>\` : ""}</nav></section></section>\` : ""}</main>\`;
});
export default app;
`;
}
