# Template: form app

Form app in personal Code: a request form that creates a task in one Space, validates on the server, confirms on a page and lists the latest requests. Every signed-in person can reach the routes; this template checks the allowed person before reading or writing. Creating a task is a silent Action visible to others: by default a Cloud administrator approves the version.

Owner: personal Code. Copy it into `code.ts`, replace the fictional IDs and names, then check, test and submit as usual.

<!-- check: personal -->
```ts
import { app, html, raw, spaces, type CodeHtml } from "@sdk";

// Fictional Space ID; read the real one with spaces.space.list and keep it as a constant.
const SPACE_ID = "Spc001";
// Fictional Cloud user ID. Replace it with the person allowed to use this form.
const ALLOWED_USER = "00000000-0000-4000-8000-0000000000aa";
const space = spaces.space(SPACE_ID);
const PRIORITIES = ["low", "medium", "high"] as const;
type Priority = (typeof PRIORITIES)[number];
type Values = { title: string; details: string; priority: string; due: string };
type Errors = Partial<Record<keyof Values, string>>;

// One field: its label, the control, and the error beside it.
const field = (label: string, control: CodeHtml, error?: string) => html`
  <label class="field"><span>${label}</span>${control}${error && html`<small class="error">${error}</small>`}</label>`;
const invalid = (error?: string) => (error ? "true" : "false");

const page = async (values: Values, errors: Errors = {}, created?: string) => {
  const { data: recent } = await spaces.task.list({ spaceId: SPACE_ID, status: "active", sort: "created", sortDesc: true, limit: 10 });
  return html`
    <title>Requests</title>
    <main class="page">
      <h1>Requests</h1>
      <p class="muted">Creates a task in the team Space</p>
      ${created && html`<p class="notice" data-tone="ok">Task “${created}” was created.</p>`}
      <div class="grid">
        <form method="post" action="./request" class="section">
          <h2>New request</h2>
          ${field("What do you need?", html`<input name="title" value="${values.title}" aria-invalid="${invalid(errors.title)}" required>`, errors.title)}
          ${field("Details", html`<textarea name="details" rows="4" aria-invalid="${invalid(errors.details)}">${values.details}</textarea>`, errors.details)}
          ${field("Priority", html`<select name="priority">${PRIORITIES.map(priority => html`
            <option value="${priority}" ${priority === values.priority && raw("selected")}>${priority[0]!.toUpperCase() + priority.slice(1)}</option>`)}
          </select>`, errors.priority)}
          ${field("Due date", html`<input name="due" type="date" value="${values.due}" aria-invalid="${invalid(errors.due)}">`, errors.due)}
          <button class="btn primary">Send request</button>
        </form>
        <section class="section">
          <h2>Latest requests</h2>
          ${recent.length === 0
            ? html`<p class="muted">No open requests.</p>`
            : html`<table class="table"><thead><tr><th>Request</th><th>Created</th></tr></thead>
                <tbody>${recent.map(task => html`<tr><td>${task.title}</td><td>${task.createdAt.slice(0, 10)}</td></tr>`)}</tbody></table>`}
        </section>
      </div>
    </main>
  `;
};

const empty: Values = { title: "", details: "", priority: "medium", due: "" };

app.use(async (c, next) => {
  if (c.user?.id !== ALLOWED_USER) return c.json({ error: "forbidden" }, 403);
  return next();
});

app.get("/", () => page(empty));

app.post("/request", async c => {
  const form = await c.req.formData();
  const values: Values = {
    title: String(form.get("title") ?? "").trim(),
    details: String(form.get("details") ?? "").trim(),
    priority: String(form.get("priority") ?? "medium"),
    due: String(form.get("due") ?? "").trim(),
  };
  const errors: Errors = {};
  if (values.title.length < 3 || values.title.length > 200) errors.title = "Enter 3 to 200 characters.";
  if (values.details.length > 2000) errors.details = "Keep the details under 2,000 characters.";
  if (!PRIORITIES.includes(values.priority as Priority)) errors.priority = "Choose a priority.";
  // Date.parse accepts 2026-02-31; a real calendar date survives the round trip.
  const realDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
  if (values.due && !realDate(values.due)) errors.due = "Use a real date such as 2026-12-01.";
  if (Object.keys(errors).length) return page(values, errors);

  // The key covers the complete request: sending the same form again after a lost answer creates one task,
  // while any other input is a different request.
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(values)));
  const key = `request:${[...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("").slice(0, 40)}`;
  const task = await space.task.create({
    title: values.title,
    ...(values.details ? { description: values.details } : {}),
    priority: values.priority as Priority,
    ...(values.due ? { deadline: values.due } : {}),
    idempotencyKey: key,
  });
  return page(empty, {}, task.title);
});

export default app;
```
