# Template: report with chart

A report page in personal Code: how many tasks of one Space were created per week, as key figures, a bar chart and
the table behind it, with the numbers as a CSV export. The page reads live data on each request and changes nothing.

Owner: personal Code. Copy it into `code.ts`, replace the fictional IDs, then check, test and submit as usual.

The server draws the chart as inline SVG from the same rows as the table, so the chart and the table never disagree
and the page needs no script.

<!-- check: personal -->
```ts
import { app, html, spaces } from "@sdk";

// Fictional Space ID; read the real one with spaces.space.list and keep it as a constant.
const SPACE_ID = "Spc001";
// Fictional Cloud user ID. Replace it with the person allowed to see this report.
const ALLOWED_USER = "00000000-0000-4000-8000-0000000000aa";

/** The Monday of a date's week, as YYYY-MM-DD (UTC). */
const week = (iso: string) => {
  const day = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
};

app.use(async (c, next) => {
  if (c.user?.id !== ALLOWED_USER) return c.json({ error: "forbidden" }, 403);
  return next();
});

/** Open tasks counted by the week they were created, oldest week first. */
const perWeek = async () => {
  const { data: tasks, page } = await spaces.task.list({ spaceId: SPACE_ID, status: "active", sort: "created", sortDesc: true, limit: 100 });
  const counts = new Map<string, number>();
  for (const task of tasks) counts.set(week(task.createdAt), (counts.get(week(task.createdAt)) ?? 0) + 1);
  const rows = [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([weekStart, created]) => ({ week: weekStart, created }));
  return { rows, total: tasks.length, more: page?.hasMore ?? false };
};

/** A bar per week, as SVG the page shows without a script; the colours follow the theme through the kit's tokens. */
const bars = (rows: { week: string; created: number }[]) => {
  const top = Math.max(1, ...rows.map(row => row.created));
  const width = 40;
  return html`<svg viewBox="0 0 ${rows.length * width} 120" role="img" aria-label="Tasks created per week" style="width:100%;height:auto">
    ${rows.map((row, index) => {
      const height = Math.round((row.created / top) * 100);
      return html`<rect x="${index * width + 6}" y="${110 - height}" width="${width - 12}" height="${height}" rx="3" fill="var(--k2-blue)"><title>${row.week}: ${row.created}</title></rect>`;
    })}
  </svg>`;
};

app.get("/", async () => {
  const { rows, total, more } = await perWeek();
  const busiest = rows.reduce((top, row) => (row.created > (top?.created ?? 0) ? row : top), rows[0]);
  return html`
    <title>Task report</title>
    <main class="page">
      <h1>Task report</h1>
      <p class="muted">Open tasks by the week they were created${more ? " (the latest 100)" : ""}</p>
      <div class="stats">
        <div class="stat"><span>Open tasks</span><strong>${total}${more ? "+" : ""}</strong></div>
        <div class="stat"><span>Weeks</span><strong>${rows.length}</strong></div>
        <div class="stat"><span>Busiest week</span><strong>${busiest?.created ?? 0}</strong><small>${busiest?.week ?? "none yet"}</small></div>
      </div>
      ${rows.length === 0
        ? html`<p class="notice" data-tone="info">No open task yet.</p>`
        : html`
          <div class="grid">
            <section class="section"><h2>Created per week</h2>${bars(rows)}</section>
            <section class="section">
              <h2>Per week</h2>
              <table class="table">
                <thead><tr><th>Week of</th><th class="num">Created</th></tr></thead>
                <tbody>${rows.map(row => html`<tr><td>${row.week}</td><td class="num">${row.created}</td></tr>`)}</tbody>
              </table>
              <p><a class="btn" href="./tasks-per-week.csv">Export CSV</a></p>
            </section>
          </div>`}
    </main>
  `;
});

app.get("/tasks-per-week.csv", async c => {
  const { rows } = await perWeek();
  return c.file(["Week of,Created", ...rows.map(row => `${row.week},${row.created}`)].join("\r\n"), { name: "tasks-per-week.csv", type: "text/csv" });
});

export default app;
```
