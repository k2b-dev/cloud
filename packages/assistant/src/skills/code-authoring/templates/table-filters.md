# Template: table with filters

A table page in personal Code: the open tasks of one Space, a search that the server applies through the address,
a quick filter in the browser, and a CSV export from its own route. Every signed-in person can reach the route; this template checks
the allowed person before reading.

Owner: personal Code. Copy it into `code.ts`, replace the fictional IDs, then check, test and submit as usual.

The search is a GET form: its value lands in the address (`?q=…`), so reload, Back and a shared link show the same
rows. The quick filter is a few lines of plain JavaScript that hide rows already on the page; they run because the
route asks for `{ scripts: true }`, which the Code policy approves like its other rows. The export is a link to
a route that answers with `c.file`; the browser saves it under the name the route gives.

<!-- check: personal -->
```ts
import { app, html, spaces } from "@sdk";

// Fictional Space ID; read the real one with spaces.space.list and keep it as a constant.
const SPACE_ID = "Spc001";
// Fictional Cloud user ID. Replace it with the person allowed to see these tasks.
const ALLOWED_USER = "00000000-0000-4000-8000-0000000000aa";

app.use(async (c, next) => {
  if (c.user?.id !== ALLOWED_USER) return c.json({ error: "forbidden" }, 403);
  return next();
});

/** The open tasks that match a search, the same for the page and its export. */
const openTasks = async (query: string) => {
  const { data: tasks, page } = await spaces.task.list({ spaceId: SPACE_ID, status: "active", sort: "created", sortDesc: true, limit: 100 });
  const rows = tasks
    .filter(task => !query || task.title.toLowerCase().includes(query.toLowerCase()))
    .map(task => ({ title: task.title, created: task.createdAt.slice(0, 10) }));
  return { rows, more: page?.hasMore ?? false };
};

app.get("/", async c => {
  const query = (c.req.query("q") ?? "").trim().slice(0, 100);
  const { rows, more } = await openTasks(query);
  return html`
    <title>Open tasks</title>
    <main class="page">
      <h1>Open tasks</h1>
      <p class="muted">${rows.length}${more ? "+" : ""} tasks${query && html` matching “${query}”`}</p>
      <form method="get" action="./" class="row">
        <label class="field"><span>Search</span><input name="q" value="${query}" type="search" maxlength="100"></label>
        <button class="btn">Search</button>
        ${query && html`<a class="btn" href="./">Clear</a>`}
      </form>
      <section class="section">
        <div class="row">
          <label class="field"><span>Quick filter</span><input id="quick" type="search" placeholder="Filter these rows"></label>
          <a class="btn" href="./open-tasks.csv?q=${encodeURIComponent(query)}">Export CSV</a>
        </div>
        ${rows.length === 0
          ? html`<p class="muted">No open task matches.</p>`
          : html`<div class="scroll"><table class="table" id="tasks">
              <thead><tr><th>Task</th><th>Created</th></tr></thead>
              <tbody>${rows.map(row => html`<tr><td>${row.title}</td><td>${row.created}</td></tr>`)}</tbody>
            </table></div>`}
      </section>
    </main>
    <script>
      const quick = document.getElementById("quick");
      quick.addEventListener("input", () => {
        const term = quick.value.toLowerCase();
        for (const row of document.querySelectorAll("#tasks tbody tr")) row.hidden = !row.textContent.toLowerCase().includes(term);
      });
    </script>
  `;
}, { scripts: true });

app.get("/open-tasks.csv", async c => {
  const { rows } = await openTasks((c.req.query("q") ?? "").trim().slice(0, 100));
  // A cell a spreadsheet would read as a formula starts with an apostrophe, also after spaces, tabs or a BOM.
  const cell = (value: string) => `"${(/^[\s\uFEFF]*[=+\-@\t\r]/u.test(value) ? `'${value}` : value).replaceAll('"', '""')}"`;
  const csv = ["Task,Created", ...rows.map(row => `${cell(row.title)},${row.created}`)].join("\r\n");
  return c.file(csv, { name: "open-tasks.csv", type: "text/csv" });
});

export default app;
```
