# Template: report with chart

A report page in personal Code: how many tasks of one Space were created per week, as key figures, a bar chart and
the table behind it, with the numbers as a download. The page reads live data on each request and changes nothing.

Owner: personal Code. Copy it into `code.ts`, replace the fictional IDs, then check, test and submit as usual.

The server shapes the data; the page draws it with `cloud.chart`, from the same rows as the table, so the chart and
the table never disagree.

<!-- check: personal -->
```ts
import { app, html, inlineJson, spaces, type CodeChartDescription } from "@sdk";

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

app.get("/", async () => {
  const { data: tasks, page } = await spaces.task.list({ spaceId: SPACE_ID, status: "active", sort: "created", sortDesc: true, limit: 100 });
  const counts = new Map<string, number>();
  for (const task of tasks) counts.set(week(task.createdAt), (counts.get(week(task.createdAt)) ?? 0) + 1);
  const rows = [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([weekStart, created]) => ({ week: weekStart, created }));
  const busiest = rows.reduce((top, row) => (row.created > (top?.created ?? 0) ? row : top), rows[0]);
  const chart: CodeChartDescription = {
    kind: "bar",
    title: "Tasks created per week",
    data: rows.map(row => ({ label: row.week, value: row.created })),
  };
  return html`
    <title>Task report</title>
    <main class="page">
      <h1>Task report</h1>
      <p class="muted">Open tasks by the week they were created${page?.hasMore ? html` (the latest 100)` : ""}</p>
      <div class="stats">
        <div class="stat"><span>Open tasks</span><strong>${tasks.length}${page?.hasMore ? "+" : ""}</strong></div>
        <div class="stat"><span>Weeks</span><strong>${rows.length}</strong></div>
        <div class="stat"><span>Busiest week</span><strong>${busiest?.created ?? 0}</strong><small>${busiest?.week ?? "none yet"}</small></div>
      </div>
      ${rows.length === 0
        ? html`<p class="notice" data-tone="info">No open task yet.</p>`
        : html`
          <div class="grid">
            <section class="section"><div id="chart"></div></section>
            <section class="section">
              <h2>Per week</h2>
              <table class="table">
                <thead><tr><th>Week of</th><th class="num">Created</th></tr></thead>
                <tbody>${rows.map(row => html`<tr><td>${row.week}</td><td class="num">${row.created}</td></tr>`)}</tbody>
              </table>
              <div class="row"><button class="btn" id="download" type="button">Download CSV</button></div>
            </section>
          </div>`}
    </main>
    <script type="module">
      const element = document.getElementById("chart");
      if (element) {
        await cloud.chart(element, ${inlineJson(chart)});
        document.getElementById("download").addEventListener("click", () => cloud.download(${inlineJson(rows)}, "csv", "tasks-per-week"));
      }
    </script>
  `;
});

export default app;
```
