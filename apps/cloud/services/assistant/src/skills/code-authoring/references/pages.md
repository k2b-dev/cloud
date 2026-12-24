# Pages

A Code page is a route that returns HTML made with the `html` tag from `@sdk`:
`` app.get("/", () => html`<h1>Hello</h1>`) ``. Write plain HTML, CSS and
JavaScript, as for any web page, with the kit's classes where they fit. There
is no build step, no framework and no Tailwind. Cloud shows the page in a
sandboxed frame, with the kit already loaded.

Return `c.html(page, 500)` for a recovery page after an unexpected failure.
Pages default to 200; an explicit status is an integer in 200–299 or 400–599,
except 204 and 205. Use `c.redirect` for redirects. Returned 5xx responses count
as failed runs; returned 4xx responses remain successful. Cloud still checks access to the page's data
before delivering the answer, and never retries the request automatically.

Core hosts the active version at `/code/<code-id>/…`. Routes need a signed-in
member unless they declare `{ public: true }`; guests are refused ([Access](access.md)).
The handler gets `c.user` with `id`, `username`, effective `groupIds` and `groupNames`, account `kind`
(always `"user"` here) and display `name`. Check these fields before reading or returning restricted data. Public
routes always get `null`, including for signed-in visitors.

Use `c.locale` and `c.timeZone` for the visitor's resolved request language and
IANA time zone, including local date inputs. They follow Cloud's request
preferences and installation defaults on public and member routes. They grant
no authority; Code receives no cookies or incoming headers.

## Conventions

- One route, one page. Give every page a `<title>` and one `<h1>`; Cloud shows the title outside the frame.
- Start from a template: [dashboard](template-dashboard-page.md), [table with filters](template-table-filters.md),
  [form app](template-form-app.md), [report with chart](template-chart-report.md) or [survey](template-survey.md).
  Keep their structure: `page`, then key figures, then sections.
- Use the kit's classes and tokens. Write your own `<style>` only for what the kit lacks, with `var(--k2-…)`
  colours and no fixed widths over 390 px.
- Put data the browser needs into the page with `inlineJson`, never by building JavaScript from strings.
- Read data on the server and check `c.user` there. The browser is for interaction: filtering what is shown,
  charts, downloads, asking before an action.
- Plain links and forms need no script. Reach for `fetch("./…")` only when the page updates part of itself.
- For a large file, link to an own route that returns `c.file(stream, { name, type })`.
  Start from [Inventarliste als CSV](template-inventory-csv.md) or [DATEV-Export für September](template-datev-export.md).
  A stream can be a `ReadableStream`, an async iterable or an iterable of text/byte chunks. Cloud downloads it
  through the browser without passing bytes into the frame or running the route twice. Keep the source paginated;
  the operator's file-byte, wall-clock and SDK-call limits apply. A failed stream fails the download.
  `fetch("./export.csv")` still reads a bounded answer and rejects oversized files with `code_answer_too_large`.
- Write own addresses relative to the page: `./orders`, `../`. An address that starts with `/` names the Cloud's
  root, outside this Code, and leads nowhere.
- Add a GET test case for every page, and fix every `error` in its `page.findings` before you submit
  ([Testing](testing.md#page-findings)).

## The smallest page

<!-- check: personal -->
```ts
import { app, html } from "@sdk";

app.get("/", () => html`
  <title>Reading list</title>
  <main class="page">
    <h1>Reading list</h1>
    <p class="muted">Updated each Monday</p>
    <section class="section">
      <h2>This week</h2>
      <p>Nothing is due.</p>
    </section>
  </main>
`);
export default app;
```

## Values are escaped

Every `${value}` is escaped, in text and in quoted attributes, so data from
mail, tasks or visitors stays text. Allowed values are text, numbers, `html`
parts and lists of them. `false`, `null` and `undefined` insert nothing, so
`` ${done && html`<p>Done</p>`} `` shows a part only when it applies. Objects,
dates, promises and functions are type errors: format them first and `await`
data before the template.

- Lists: `` ${rows.map(row => html`<tr><td>${row.name}</td></tr>`)} ``.
- `raw(text)` inserts markup without escaping. Use it only for markup the Code
  wrote itself, never for data.
- `inlineJson(value)` puts data into a script safely:
  `<script type="module">const rows = ${inlineJson(rows)};</script>`.
- Quote every attribute that holds a value: `title="${name}"`, never
  `title=${name}`. Never put data into `href="javascript:…"`, an `on…`
  attribute or a `<style>` block.

A page is at most 128 KiB of HTML. A string is never a page; return `html`.

## Where a page appears

Each route decides; there is no setting for the whole Code.

Give each page a short name in the Code's language with
`app.get(path, { title: "My loans" }, handler)`. Declare constant plain text
of 1–200 characters. This name appears in the Code page list and the owner's
navigation for member GET pages only (including `app.all` routes that serve
GET). POST, public and parameterised routes are never listed. A route's title
also names its runs: give a viewing route a page name and a route that changes
data an action name, such as `app.post(path, { title: "Record return" }, handler)`.
The HTML `<title>` still names the opened page's header and browser tab.

- **Members' route** (no `public`): inside the Cloud layout, in the app card
  of the member's workspace, with the icon bar and their apps. Without a
  session, the browser goes to sign-in and comes back. The page's `<title>`
  names it in the header and the browser tab.
- **Public route** (`{ public: true }`): in the frame of the Cloud's visitor
  pages, for everyone, signed-in members included: the Cloud's logo and name
  on top, the page as one card in a column up to 640 px wide with the label as
  its top row, the footer with legal links, language and theme. `c.user` is `null`
  there, so a member sees exactly what visitors see. Use it for forms and
  pages people open from a link, such as a survey
  ([survey template](template-survey.md)).
- **`{ layout: "plain" }`**: the page alone, filling the window, with only the
  label floating above its bottom edge, for a screen you hang up, such as an
  information board.

Cloud draws the frame and the label outside the page: in a footer at the
bottom edge, or as the card's top row in the visitor frame. It says whose page
it is: everyone sees an app's name or only the type of a mailbox or place; a
person's name only members see, visitors without an account see that someone
built it. Every page also shows "no passwords"
there without a press. A press opens a card with what Cloud
checks, which version runs (only for people who may see the Code), what Cloud
passes to the page about the visitor's account, and, for members,
**Report page**, which goes to the Cloud's admins, never to the owner. A page
cannot reach, restyle, cover or word this label. Do not ask visitors for
passwords, recovery codes or other credentials.

## What the frame allows

The page runs in its own opaque origin. It has no Cloud cookie, storage or
DOM. Its links, forms and `fetch` calls reach this Code's own routes as the
viewer, through Cloud; the routes read with the Code's rights on the server.
Other sites, other Codes and the rest of the Cloud are out of reach, and so are
images, fonts, scripts and styles from a URL. Images are `data:` URLs or inline
SVG.

## The kit

Cloud loads the kit into every page. Its classes use Cloud's design tokens,
follow the viewer's light or dark theme and work at phone width:

| Class | Use |
| --- | --- |
| `page` | The page's column; `page narrow` for forms and text |
| `muted` | A quiet line, such as the line under the title |
| `section` | A topic with an `h2` and its content |
| `grid` | Cards or panels side by side, one column on a phone |
| `stats`, `stat` | Key figures: `<div class="stat"><span>Label</span><strong>12</strong><small>Note</small></div>` |
| `table`, `num` | A data table; `num` aligns numbers to the right |
| `scroll` | A wrapper that lets a wide table scroll sideways |
| `badge` | A short state; `data-tone="ok"`, `warn`, `bad` or `info` |
| `notice` | A message box with a `data-tone` |
| `btn` | A button or link button; `btn primary`, `btn danger` |
| `field` | A label around a field: `<label class="field"><span>Name</span><input name="name"></label>` |
| `error` | The error under a field, beside `aria-invalid="true"` on the field |
| `row` | Buttons or fields in one line that wraps |

Free `<style>` is allowed. Use the kit's custom properties, such as
`var(--k2-text)`, `var(--k2-muted)`, `var(--k2-line)` and `var(--k2-surface)`,
so your colours follow the theme.

## Links and forms

Addresses are relative to the page, as on any website. From the page at `/`,
`<a href="./orders/A100">` opens that page of this Code, and from there
`<a href="../">` leads back; Back returns too. A
`<form method="post" action="./orders">` sends its fields to an own route
through Cloud, with the session's CSRF token. The route answers with a page,
which replaces the current one, a redirect to another own page, or
`c.json`/`c.text`, which the frame shows as text. A redirect's path, such as
`c.redirect("/orders/A100")`, is this Code's own. Submitted values are strings;
parse and validate every field on the server. To report invalid input, return
the form again with the values and an error beside each field.

<!-- check: personal -->
```ts
import { app, html } from "@sdk";

type Quote = { hours: string; rate: string };
type Errors = Partial<Record<keyof Quote, string>>;

const form = (values: Quote, errors: Errors = {}, total?: number) => html`
  <title>Quote</title>
  <main class="page narrow">
    <h1>Quote</h1>
    <form method="post" action="./quote" class="section">
      <label class="field"><span>Hours</span>
        <input name="hours" type="number" step="0.25" value="${values.hours}" aria-invalid="${errors.hours ? "true" : "false"}" required>
        ${errors.hours && html`<small class="error">${errors.hours}</small>`}
      </label>
      <label class="field"><span>Rate per hour (EUR)</span>
        <input name="rate" type="number" step="0.01" value="${values.rate}" aria-invalid="${errors.rate ? "true" : "false"}" required>
        ${errors.rate && html`<small class="error">${errors.rate}</small>`}
      </label>
      <button class="btn primary">Calculate</button>
    </form>
    ${total !== undefined && html`<p class="notice" data-tone="ok">Total: ${total.toFixed(2)} EUR</p>`}
  </main>
`;

app.get("/", () => form({ hours: "", rate: "" }));
app.post("/quote", async c => {
  const data = await c.req.formData();
  const values = { hours: String(data.get("hours") ?? ""), rate: String(data.get("rate") ?? "") };
  const hours = Number(values.hours);
  const rate = Number(values.rate);
  const errors: Errors = {};
  if (!(Number.isFinite(hours) && hours > 0 && hours <= 1000)) errors.hours = "Enter between 0 and 1,000 hours.";
  if (!(Number.isFinite(rate) && rate > 0 && rate <= 10000)) errors.rate = "Enter a rate between 0 and 10,000.";
  if (errors.hours || errors.rate) return form(values, errors);
  return form(values, {}, Math.round(hours * rate * 100) / 100);
});
export default app;
```

When the answer is lost, Cloud says that the step may have run; it never
repeats a POST. Make POST handlers safe to repeat: use idempotency keys
derived from the input for Actions. Requests have 8 seconds including queueing,
bodies up to 8 KiB (4 KiB for public routes), responses up to 128 KiB.

## Plain web code

Write the page as any web page. Scripts need the route option
`{ scripts: true }`, which an administrator approves like other policy rows.

- `fetch("./api/items")` and `fetch("./save", { method: "POST", body })` call
  this Code's own routes as the viewer. Bodies are text, JSON or form fields,
  up to 8 KiB.
- Links and `<form method="get|post">` to own routes work without a script; the
  browser validates `required`, `pattern`, `min`, `maxlength`.
- A route answers a download with `c.file(body, { name: "orders.csv", type: "text/csv" })`;
  link to it with `<a href="./orders.csv">`.
- `<meta http-equiv="refresh" content="5">` reloads the page, for an export that
  is still being prepared.
- `confirm()` and `alert()` show Cloud's dialog and notice. Ask inside a click
  or submit handler, such as `<form onsubmit="return confirm('Delete?')">`:
  `confirm()` returns `false` at once, and when the viewer agrees Cloud
  repeats that click or submit with `confirm()` returning `true`, for exactly
  the request it asked about. `prompt()` returns `null`; ask with a form. The
  handler needs `{ scripts: true }`; without it the form sends without asking,
  so show a confirmation page from the route instead. A message after an action
  belongs in the page the route returns (`.notice`).
- Other sites, other Codes and the rest of the Cloud are not reachable from the
  page. Do that on the server, in a route. `location.href`/`location.reload()`
  do not navigate; use links, forms or the refresh tag.
- Libraries are files in the Code project, served from its own routes, never
  from a CDN.

## Build a page from live data

Read data inside the handler, on each request, and shape it in plain
TypeScript. Pages of every Code open for **every signed-in member**, and
their data comes from the Code's account, so check `c.user` before showing
resource data ([Access](access.md)). This mailbox page counts open
conversations for one team:

<!-- check: resource mail.mailbox -->
```ts
import { app, html, owner } from "@sdk";

// Fictional ID of the group that may see this mailbox's data.
const TEAM = "00000000-0000-4000-8000-0000000000aa";
const count = (items: readonly unknown[], hasMore: boolean) => (hasMore ? `${items.length}+` : String(items.length));

app.use(async (c, next) => {
  if (!c.user?.groupIds.includes(TEAM)) return c.json({ error: "Forbidden" }, 403);
  return next();
});

app.get("/", async () => {
  const { data: open, page: openPage } = await owner.conversation.list({ view: "needs_action", limit: 50 });
  const { data: waiting, page: waitingPage } = await owner.conversation.list({ view: "waiting", limit: 50 });
  return html`
    <title>Inbox</title>
    <main class="page">
      <h1>Inbox</h1>
      <p class="muted">Needs action and waiting</p>
      <div class="stats">
        <div class="stat"><span>Needs action</span><strong>${count(open, openPage?.hasMore ?? false)}</strong></div>
        <div class="stat"><span>Waiting</span><strong>${count(waiting, waitingPage?.hasMore ?? false)}</strong></div>
      </div>
      <section class="section">
        <h2>Needs action</h2>
        ${open.length === 0
          ? html`<p class="muted">Nothing needs action.</p>`
          : html`<div class="scroll"><table class="table">
              <thead><tr><th>Subject</th><th>People</th><th class="num">Messages</th></tr></thead>
              <tbody>${open.map(item => html`<tr><td>${item.title}</td><td>${item.participants}</td><td class="num">${item.messageCount}</td></tr>`)}</tbody>
            </table></div>`}
      </section>
    </main>
    <meta http-equiv="refresh" content="60">
  `;
});
export default app;
```

This page deliberately reads one page per view. When `page.hasMore` is true,
mark the count with "+" instead of presenting it as exact. Follow the bounded
cursor pattern in [Data](data.md) when the task needs more pages.

## Routes and parameters

Paths have literal segments, which may hold dots (`/export.csv`), and `:name` parameters, read with
`c.req.param(name)`; query strings with `c.req.query(name)`.

<!-- check: personal -->
```ts
import { app, html, type CodeHtml } from "@sdk";

const orders: Record<string, { customer: string; total: number; paid: boolean }> = {
  A100: { customer: "Example Ltd", total: 240, paid: false },
};
const page = (title: string, body: CodeHtml) => html`<title>${title}</title><main class="page narrow">${body}</main>`;

app.get("/orders/:id", c => {
  const id = c.req.param("id");
  const order = orders[id];
  if (!order) return page("Order", html`<p class="notice" data-tone="warn">There is no order ${id}.</p>`);
  return page(`Order ${id}`, html`
    <h1>Order ${id}</h1>
    ${c.req.query("saved") === "1" && html`<p class="notice" data-tone="ok">Saved</p>`}
    <dl>
      <dt>Customer</dt><dd>${order.customer}</dd>
      <dt>Total</dt><dd>${order.total} EUR</dd>
      <dt>Paid</dt><dd>${order.paid ? "Yes" : "No"}</dd>
    </dl>
    <form method="post" action="./${id}/paid">
      <button class="btn primary">Mark as paid</button>
    </form>
    <p><a href="../">All orders</a></p>
  `);
});
app.post("/orders/:id/paid", c => c.redirect(`/orders/${c.req.param("id")}?saved=1`));
app.get("/", () => page("Orders", html`<h1>Orders</h1><p><a href="./orders/A100">Order A100</a></p>`));
export default app;
```

Signed-in page requests share a limit of 20 requests per minute per visitor,
across Code pages, also through `fetch`. Public routes retain their
per-IP and per-Code limits.

## Middleware and request variables

`app.use(async (c, next) => …)` runs before all HTTP routes registered after
it. `app.use("/private", …)` applies to `/private` and its child paths, but not
`/privately`. Write the optional prefix as a string literal of path segments;
path variables and casts are rejected. Use `/` or omit it for all paths. Several middleware functions run in
registration order. Code after `await next()` runs in reverse order as the
handler returns. Return a context Response or a page to stop, or call `next()` once.
Use `return next()` when no work follows it. Catch errors around `await next()`
to return your own failure response. Check access before calling `next()`:
work already started downstream is allowed to finish. Without a response or
a call to `next()`, the request fails with `code_invalid_response`.

Declare request variables once with the generic on `use`, and capture its
returned app for the later registrations:

<!-- check: personal -->
```ts
import { app } from "@sdk";
type Variables = { kunde: { id: string }; requestLabel: string };
const routes = app.use<Variables>(async (c, next) => {
  c.set("kunde", { id: c.req.query("kunde") ?? "default" });
  c.set("requestLabel", "Account");
  return next();
});
routes.get("/account", c => c.json({
  customerId: c.get("kunde").id,
  label: c.get("requestLabel"),
}));
export default routes;
```

`c.set` accepts only declared keys and their value types; `c.get` returns
the declared value type. Values live for one request, including while it
awaits SDK calls. They are never copied to the next request. Initialize a
variable before reading it; if it may be missing, include `undefined` in
its declared type. A prefix-scoped initializer must cover every route that
reads its variables. `app` and the returned `routes` register on the same
app; the return carries the variable types for subsequent handlers.

Middleware runs on matching public routes too; `c.user` remains `null`.
[Access checks](access.md#zugriff-pr%C3%BCfen) shows how to keep public paths reachable.
SDK calls in middleware use the same Code account, approval and declared-set
checks as calls in handlers. Register `use` at module scope, as a statement
or as the initializer of a `const` binding. Schedules and events do not run
HTTP middleware.
