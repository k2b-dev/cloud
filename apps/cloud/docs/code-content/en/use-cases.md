---
title: Use cases and templates
navTitle: Use cases
section: Guides
order: 30
description: Things to build with feat/code, from mail sorting to AI loops that read invoices, each with the code to start from.
tags: [code, templates, examples, automation, ai]
updated: 2026-11-10
---

# Use cases and templates

Each example below is real Code against the built-in apps. IDs, names and
mailboxes are fictional; read the real IDs through the SDK. Gustav knows
complete, checked templates for each case: ask it for "a weekly report into my
chat" or "a form that files a Space task", and it starts from the template.

| You want to … | Owner | Starts from |
| --- | --- | --- |
| [Sort and summarise incoming mail](#sort-and-summarise-incoming-mail) | mailbox | `app.on("mail.message.received")` |
| [Assign tasks due tomorrow and notify the team chat](#assign-tasks-due-tomorrow-and-notify-the-team-chat) | you or a mailbox | `app.on(spaces.space(...), ...)`, `app.schedule` |
| [Get a Monday report in your Gustav chat](#get-a-monday-report-in-your-gustav-chat) | you | `app.schedule` |
| [Give a team a form that files tasks](#give-a-team-a-form-that-files-tasks) | you or a mailbox | `app.use`, `app.get`, `app.post` |
| [Hand out a public survey](#hand-out-a-public-survey) | you | `{ public: true, layout: "plain" }` |
| [Receive a webhook](#receive-a-webhook) | you or a mailbox | `app.post` with `{ public: true }`, `http.fetch` |
| [Let AI read invoice attachments](#let-ai-read-invoice-attachments) | mailbox | `core.ai.generate` with `files` and `tools` |

## Sort and summarise incoming mail

Mailbox Code reacts to every new message: classify it with `core.ai.decide`,
then tag, assign, set a status or write a summary through Mail's Actions. The
[Mail example](/en/code/shared-inbox#write-the-rule-in-typescript) tags invoices. The complete Gustav template
also assigns support mail and writes a two-sentence summary.

Code drafts; people send. Sending is an Action that asks a person, and those
never run unattended in this release.

Reference: [Automate incoming mail with Code](/en/docs/platform/mail-code-automations),
including how to preview one real message without effects and catch up older mail.

## Assign tasks due tomorrow and notify the team chat

When a Space task is due tomorrow and unassigned, assign a chosen person and
write a short note in the team chat. The template listens with
`app.on(spaces.space(SPACE), "spaces.item.created", ...)` and
`app.on(spaces.space(SPACE), "spaces.item.updated", ...)`. A daily 08:00 Berlin
schedule catches tasks as the calendar advances: `spaces.item.due` fires at
the deadline, so it cannot signal the day before.

Both paths read the task and check its deadline. Unassigned tasks go through
`spaces.space(SPACE).task.update({ itemId: task.id, addAssigneeIds: [PERSON] })`.
Tasks assigned only to that person get a note through
`_chat.message.post({ conversation, body, idempotencyKey })`; tasks with other
assignees are skipped. The chat key prevents duplicate notes for the same task
and deadline. The executing account needs read and write access to the Space
and membership in the team chat.

Reference: [Complete Gustav template](https://github.com/k2b-dev/cloud/blob/main/apps/cloud/services/assistant/src/skills/code-authoring/templates/task-due-tomorrow.md),
[React to resource events](/en/docs/platform/code-sdk#react-to-resource-events).

## Get a Monday report in your Gustav chat

Personal Code runs as you. Every Monday at 08:00 Berlin time it reads overdue
tasks of a Space, asks AI for a short report and delivers it into one of your
Gustav chats:

```ts
import { app, core, spaces } from "@sdk";

const SPACE_ID = "Spc001"; // fictional
const CHAT_ID = "Chat23"; // fictional

app.schedule({ cron: "0 8 * * 1", timeZone: "Europe/Berlin", name: "weekly-report", title: "Weekly report" },
  async ({ runId, scheduledAt }) => {
    const { data: overdue, page } = await spaces.task.list({
      spaceId: SPACE_ID, status: "active", deadlineFilter: "overdue", limit: 50,
    });
    const { data: report } = await core.ai.generate({
      task: "weekly.report",
      prompt: "Write a short weekly report about these overdue tasks. Use only the given facts.",
      input: { titles: overdue.map((task) => task.title).slice(0, 20), incomplete: page?.hasMore ?? false },
      model: { class: "fast" },
      output: { type: "text", maxChars: 3000 },
    });
    const text = typeof report.output === "string" && report.output.trim() ? report.output.trim() : "No report this week.";
    await core.ai.chat(CHAT_ID).deliver({ text, idempotencyKey: `weekly-report:${scheduledAt ?? runId}` });
  });

export default app;
```

The key uses `scheduledAt`, so a retried Monday never delivers twice.
`cld code run weekly-report` starts it by hand.

Reference: [Schedules](/en/docs/platform/code-sdk#schedule-a-recurring-local-time),
[Deliver a result to your Gustav chat](/en/docs/platform/code-sdk#write-to-your-gustav-chat).

## Give a team a form that files tasks

Use a native field for a form that must work without scripts. With a script
grant, [Web Components](/en/docs/platform/code-files-and-pages#html-classes-and-web-components)
can add a calendar, formatted notes and a searchable table to the page.

Code pages are HTML with Cloud's kit: key figures, tables, forms and charts in
Cloud's look, in light and dark and on phones. Cloud shows them in a sandboxed
frame. Every signed-in person can open a non-public route, so the Code decides
who may use it. Here one middleware admits a workshop group for every route:

```ts
import { app, html, spaces } from "@sdk";

const space = spaces.space("Spc001"); // fictional
const workshopGroupIds = ["grp_workshop"]; // fictional

app.use(async (c, next) => {
  if (!c.user || !c.user.groupIds.some((id) => workshopGroupIds.includes(id)))
    return c.text("Only for the workshop team.", 403);
  return next();
});

const page = (body: ReturnType<typeof html>) => html`
  <title>Repair request</title>
  <main class="page narrow"><h1>Repair request</h1>${body}</main>
`;
const requestForm = (token: string, title = "", error?: string) => page(html`
  <form method="post" action="/request/${token}" class="section">
    <label class="field"><span>Item and problem</span>
      <input name="title" value="${title}" required aria-invalid="${error ? "true" : "false"}">
      ${error && html`<small class="error">${error}</small>`}
    </label>
    <button class="btn primary">File request</button>
  </form>
`);

app.get("/", () => requestForm(crypto.randomUUID()));

app.post("/request/:token", async (c) => {
  const token = c.req.param("token");
  const title = String((await c.req.formData()).get("title") ?? "").trim();
  if (!title || title.length > 200) return requestForm(token, title, "Describe it in up to 200 characters.");
  await space.task.create({ title, idempotencyKey: `repair:${token}` });
  return page(html`<p class="notice" data-tone="ok">Request filed. The workshop sees it in its Space.</p>`);
});

export default app;
```

The page lives at `/code/<id>/`. A form keeps its input when something fails,
and Cloud never repeats a POST on its own. The token in the address deduplicates
repeated submissions within the 24-hour idempotency receipt window; it does not
prevent duplicates after that window expires.

Reference: [Return a page](/en/docs/platform/code-sdk#return-a-page),
[Middleware and access checks](/en/docs/platform/code-sdk#check-access).

## Hand out a public survey

A route with `{ public: true, layout: "plain" }` opens without sign-in and
without the Cloud layout, like a form you hand out:

```ts
app.get("/", () => survey(), { public: true, layout: "plain" });
```

A public route has no visitor (`c.user` is always `null`), so it checks
something else, such as a closing date. Public routes need the administrator's
approval by default. Press the label on a Code page to check who owns the
page and what Cloud verifies. Never enter a password on a Code page.

Reference: the complete survey in [Where a page appears](/en/docs/platform/code-sdk#where-a-page-appears).

## Receive a webhook

A webhook is a public route that another service calls. In this release Cloud
does not verify a signature: anyone who knows the address can call it with
any content. So treat the request as a hint, never as a fact. Take only the ID
from it, ask the service's API for the real state with your secret, and act on
that answer. First ask, then act.

Code sees the method, the path, the query, the content type and the body of a
request, but no request headers. A webhook therefore arrives only with a JSON,
plain text or form body.

A fictional shipping service calls `/hooks/shipments` with a shipment ID.
When the service confirms delivery, the Code records the shipment in its
database before attempting to create a Space task:

```ts
import { app, db, http, secrets, spaces } from "@sdk";

const space = spaces.space("Spc001"); // fictional
const teamGroupIds = ["grp_team"]; // fictional

// The access check covers /team only, so /hooks stays reachable.
app.use("/team", async (c, next) => {
  if (!c.user || !c.user.groupIds.some((id) => teamGroupIds.includes(id))) return c.text("Only for the team.", 403);
  return next();
});

app.post("/hooks/shipments", async (c) => {
  // Anyone can send this. Take only the ID, and only in a known shape.
  const body: unknown = await c.req.json();
  const id = body && typeof body === "object" && "shipmentId" in body ? body.shipmentId : null;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return c.json({ ok: false }, 400);

  // Ask the service itself; the body may be made up.
  const response = await http.fetch(`https://api.shipping.example/v1/shipments/${id}`, {
    headers: { authorization: `Bearer ${secrets.SHIPPING}` },
  });
  if (response.status === 404) return c.json({ ok: true }); // unknown shipment: nothing to do
  if (response.status !== 200) return c.json({ ok: false }, 502);
  const shipment: unknown = await response.json();
  const delivered = shipment && typeof shipment === "object" && "status" in shipment && shipment.status === "delivered";
  if (!delivered) return c.json({ ok: true });

  await db.exec("CREATE TABLE IF NOT EXISTS processed (shipment_id TEXT PRIMARY KEY, state TEXT NOT NULL)");
  const claimed = await db.exec(
    "INSERT INTO processed(shipment_id, state) VALUES (?, ?) ON CONFLICT(shipment_id) DO NOTHING",
    [id, "pending"],
  );
  if (claimed.changes === 0) {
    const rows = await db.query<{ state: string }>("SELECT state FROM processed WHERE shipment_id = ?", [id]);
    if (rows[0]?.state === "done") return c.json({ ok: true });
    // An earlier attempt may have created the task. Reconcile before retrying.
    return c.json({ ok: false, code: "reconciliation_required" }, 409);
  }
  await space.task.create({ title: `Unpack shipment ${id}`, idempotencyKey: `shipment-delivered:${id}` });
  await db.exec("UPDATE processed SET state = ? WHERE shipment_id = ?", ["done", id]);
  return c.json({ ok: true });
}, { public: true });

export default app;
```

Why this stays safe without a signature:

- A made-up call can only make the Code ask the service. The Code acts only
  on what the service itself answers, with your secret.
- The database's primary key claims each shipment once, even after the
  **24-hour** task idempotency receipt expires. Keep these rows for as long as
  duplicate delivery must be prevented; deleting the Code also deletes its DB.
- The task call and DB update are not one transaction. A failure or interruption
  can leave a `pending` row, including after the task was created. A later call
  returns `409 reconciliation_required` and does not attempt another task.
  A concurrent request can see `pending` while the first is still running;
  wait for active requests to finish before reconciling. Check the shipment
  and Space tasks, then reconcile the row: mark it `done`
  when the task exists; release the claim only after confirming no task was
  created. To write the correction, submit a reviewed maintenance version with
  a private `/team/reconcile` route protected by the group check above. Have it
  update only the verified shipment row through `db.exec` with bound parameters,
  then remove that route in the next version. The CLI has no Code-DB write
  command. Do not blindly clear pending rows or rely on an expired receipt.
- If your access check runs for every route, it must let the webhook path
  through. A private prefix such as `/team`, as above, does that.

A public request body has at most 4 KiB. The route answers within 8 seconds,
and public routes share a limit of 20 requests per minute per client network
and per Code. With the default policy, the public route and the
internet origin need an administrator's approval. This release has no
signature check for incoming requests.

Reference: [Serve routes](/en/docs/platform/code-sdk#serve-routes),
[Code secrets](/en/docs/platform/code-secrets).

## Let AI read invoice attachments

This is a model loop. Mailbox Code passes a PDF attachment to the model as a
file and hands it one tool: search this mailbox. The model reads the invoice,
checks for earlier messages from the same supplier and returns structured
lines:

```ts
import { app, core, mail, owner } from "@sdk";

app.on("mail.message.received", async (event) => {
  let { data: message } = await mail.message.read({ id: event.subject.id, waitForHydration: true });
  while (message.hydrationStatus !== "complete") {
    ({ data: message } = await mail.message.read({ id: event.subject.id, waitForHydration: true }));
  }
  const pdf = message.attachments.find((item) => item.contentType === "application/pdf");
  if (!pdf) return;

  const file = await mail.attachment.content.read({ id: pdf.id });
  const { data: result } = await core.ai.generate({
    task: "invoice.lines",
    prompt: "Read the invoice. Search this mailbox for earlier messages from the supplier. " +
      "Return the invoice number and its lines. Use only values printed on the invoice.",
    input: { subject: message.subject },
    files: [file],
    tools: [owner.conversation.search],
    output: { type: "json", schema: {
      type: "object", additionalProperties: false, required: ["number", "lines"],
      properties: {
        number: { type: "string", maxLength: 64 },
        lines: { type: "array", maxItems: 100, items: {
          type: "object", additionalProperties: false, required: ["label", "grossCents"],
          properties: { label: { type: "string", maxLength: 200 }, grossCents: { type: "integer" } },
        } },
      },
    } },
  });
  // Validate result.output, then pass it to an Action of the app that owns invoices.
});

export default app;
```

The bytes never enter the Code: `FileRef` is an opaque, single-use reference.
Each tool call is an ordinary SDK call of the mailbox's account, checked and
logged like any other. The tool is bound to this mailbox, so the model cannot
search another one. What happens with the result, a stored value or a
suggestion, is the decision of the app whose Action receives it.

Reference: [Run a model loop with SDK tools and files](/en/docs/platform/code-sdk#run-a-model-loop-with-sdk-tools-and-files),
[Mail invoices to an app](/en/docs/platform/code-sdk#mail-invoices-to-an-app).

## More to call

Every app that publishes capabilities is reachable the same way: Grids tables,
Spaces tasks, chat messages, files, contacts, and the apps your organisation
adds. [Find your API](/en/code/api) shows where your installation lists them.
