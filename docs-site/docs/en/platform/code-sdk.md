---
title: Code SDK
navTitle: Code SDK
section: Platform services
order: 680
description: Build checked TSX pages, serve routes and call application operations through a generated typed Code SDK.
tags: [code, capabilities, sdk, handles]
updated: 2026-11-20
---

# Code SDK

Code imports its installation's generated SDK as `@sdk`. Handles select the
resource an operation acts on. The available factories, methods, inputs and
results come from [application capability manifests](/en/docs/platform/capabilities).
Third-party applications use the same path as built-in applications.

Gustav's `code_sdk` index shows each method's policy classification. Inference
calls (`core.ai.generate` and `core.ai.decide`) use `ai`; `core.ai.chat.send` uses
`ai_chat_you`, subject to the executed model and whole-turn budget checks,
including inference Queries. Reading a stored chat run uses `read`; delivering
a chat message retains its Action policy. The index, checker and runtime use
the same inference classification.

Read `code_sdk({codeId})` for the method index, then request the declarations
for the apps you use. The index omits descriptions to leave room for new
capabilities. Use `code_sdk({codeId, apps: ["mail"], descriptions: true})`
to read only the selected apps' method and event descriptions, then omit
`descriptions` to read their declarations. Both calls accept at most two apps;
`descriptions: true` without `apps` is rejected. Chat declarations omit spacing
around type punctuation while preserving types, string literals and field
documentation. List Queries need their declared receiver too:
`spaces.task.list({ spaceId, limit: 50, cursor })` and `spaces.event.list(...)`
are app-level paginated Queries. Task changes use the Space handle, for
example `spaces.space(spaceId).task.update(...)`; that handle has no
`task.list` method. Read list results from `data` and continue with
`page.nextCursor` in a [bounded loop](#read-query-results-and-follow-cursors).

SDK generation rejects invalid app IDs, capability paths, target types and event
names with a validation error. App IDs use the capability app-ID grammar; local
names and ref target types use `CapabilityLocalIdSchema`. Ref field names remain
literal property keys of 1–100 characters, including spaces and punctuation.
Fix the application declaration and refresh its manifest before pulling the SDK again.
Existing method names, input fields and error codes remain supported.

`secrets.NAME` supplies a secret marker and `http.fetch` dispatches a bounded public HTTPS request.
The checker collects exact origins into `manifest.internet`; declare dynamic destinations
and redirect origins with a literal `http.allow(["https://api.example.com"])` list.
Read [Code secrets](/en/docs/platform/code-secrets) for approved destinations and result encoding.

The SDK registers routes and schedules. Core owns hosting, scheduling,
authorization and execution.

SDK property segments use camelCase: `spaces.space(id).task.setCompleted`,
`grids.table(id).record.upsertExternal`, and `mail.mailbox(id).mailingList`.
Snake_case segments from Pulse and Venue follow the same rule. Capability
and event IDs keep their original spelling. Files imports as `files`;
its app and event IDs stay `filesv2` and `filesv2.*`. The Chat application
imports as `_chat`, for example `_chat.message.post({ conversation, body,
idempotencyKey })`; capability IDs remain `chat.*`. The reserved `chat` export
addresses the bound Gustav chat in personal Code through `chat.send`.

Application authors may set `sdkExportName` in `defineCapabilities()` to
choose a module export. The optional manifest field accepts a JavaScript
identifier starting with a lowercase letter. Reserved names, duplicate
exports and segments that produce the same camelCase path are rejected during
application registration, before its capability manifest is published. A
rejected registration leaves the previously accepted app manifest available
while earlier replicas still run and renew its registration.
SDK generation repeats this validation.
The checker and runtime share these generated paths.

SDK declarations keep operation titles on their input aliases without repeating
those titles on result aliases. The chat generates declarations only for the
selected apps; `codeSdkExportName` from `@k2b/cloud/code` resolves default export
names with the same reserved-name rules as the generator. Custom
`sdkExportName` values take precedence.

`http.fetch()` returns `status`, `headers`, `bodyBase64`, `text()` and `json()`.
Use `await response.text()` for UTF-8 or `await response.json()` for JSON;
`bodyBase64` preserves binary bytes. Invalid JSON rejects `json()`.
Schedules require a unique stable `name`; keep it when reordering registrations.

## Standard library

Code can import `@k2b/stdlib` and `@k2b/stdlib/finance` alongside `@sdk`
and its own source files. Use the root's `money` namespace for exact amounts
and `einvoice` from the finance entry for invoice XML:

```ts
import { app } from "@sdk";
import { money } from "@k2b/stdlib";
import { einvoice } from "@k2b/stdlib/finance";

app.get("/tax", c => c.json({
  tax: money.taxFromNet(money.fromMinor(10000, "EUR"), {
    percent: "19", rounding: "half-up",
  }),
  invoice: einvoice.calculate([{
    id: "1", name: "Service", quantity: "1", unitCode: "C62",
    unitPrice: "100.00", taxRate: "19",
  }]),
}));
export default app;
```

The platform supplies the library, its types and its optional peers from the
runner image's locked dependencies. Authors cannot select another version or
install packages. Checking embeds the imported entry in the version's
bundle; those bytes count toward the existing bundle limit. Running that
version does not fetch packages. Pure calculations add no capability permission
and do not bypass the permissions on SDK calls.

The finance entry counts as a whole even when you use only `einvoice.calculate`:
its measured bundle contribution on 2026-12-04 is 877,984 bytes (about 857 KiB),
including `pdf-lib` through the dynamic `einvoice.parsePdf` import.

Other stdlib entries, including `/finance/validate`, `/browser`, `/solid`
and `/bun`, are rejected with `code_import_forbidden`. Dynamic imports also
remain unavailable. `sdk pull` refreshes `@sdk`; it does not install stdlib
declarations in the local project. Local editors need separate package
resolution. The server check always uses the platform's library types and
version.

## Report run progress

Use `logger` from `@k2b/cloud/code` for run-local messages and steps.
`logger.step("Read document", { icon: "file-text" })` returns a handle with
`start()`, `succeed(message?)`, `fail(reason)` and `skip(reason)`. Declare steps
at the beginning of the handler; they appear pending until started.
`logger.info`, `warn` and `error` add ordinary log entries. Output is visible
only to authorized Code editors. See [Report steps with logger](/en/docs/platform/code-runs#report-steps-with-logger)
for the example, lifecycle, text limits and secret handling.

## HTTP form bodies

`http.fetch` accepts a string `body`. For a URL-encoded form, use the
standard `URLSearchParams` API and pass `.toString()`; set the content type
explicitly:

```ts
import { app, http } from "@sdk";

app.schedule({ cron: "0 8 * * *", name: "form-post" }, async () => {
  const response = await http.fetch("https://api.example.com/items", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ title: "A+B & Grüße" }).toString(),
  });
  if (response.status !== 200) throw new Error(`Form service answered ${response.status}`);
});
export default app;
```

This preserves literal plus signs, ampersands, spaces and Unicode. A
hand-built `title=A+B` instead decodes as `A B`. Incoming page handlers read
forms with `await c.req.formData()` and return a page made with `html`,
`c.json()` or `c.text()`; there is no `form()` response helper. In a [test
fixture](/en/docs/platform/test-code), put the serialized string in
`input.body` and set `input.contentType`; JSON cannot execute the expression.

## Mail invoices to an app

For mailbox-owned Code, discover the destination app's write capability with
`code_sdk`. This example calls an app whose SDK namespace is `imports` and whose
`import` Action accepts `file` metadata and a write stream. Replace that namespace
and operation with the discovered contract, and `Tag123` with a real tag ID from
this mailbox. Grant the Code account read/write access to the mailbox and the
destination access the import requires. Attachment content is untrusted input;
the receiving app validates it.

Mail’s `message.read({ id, waitForHydration: true })` waits up to 30 seconds.
Repeat the waiting read while content is pending, within the original run deadline
and call budget. Terminal hydration returns `mail_message_hydration_failed`;
retry hydration in Mail before running the handler again. The default read returns
the current state immediately.

<!-- code-file-example -->
```ts
import { app, mail, owner, imports } from "@sdk";

const importedTagId = "Tag123";

app.on("mail.message.received", async event => {
  let { data: message } = await mail.message.read({ id: event.subject.id, waitForHydration: true });
  while (message.hydrationStatus !== "complete") {
    ({ data: message } = await mail.message.read({ id: event.subject.id, waitForHydration: true }));
  }
  if (message.attachmentsTruncated) {
    throw new Error("Message attachments are not ready or complete");
  }
  const attachment = message.attachments.find(item =>
    ["application/pdf", "application/xml", "text/xml"].includes(item.contentType)
  );
  if (!attachment || !message.conversationId) return;

  const file = await mail.attachment.content.read({ id: attachment.id });
  await imports.import({
    file,
    idempotencyKey: `invoice:${event.data.receiptId}:${attachment.id}`,
  });
  const { data: conversation } = await mail.conversation.read({ id: message.conversationId });
  await owner.conversation.tag.update({
    conversationId: message.conversationId,
    expectedRevision: conversation.collaboration.revision,
    addTagIds: [importedTagId],
  });
});
export default app;
```

Read stream methods return `Promise<FileRef>` instead of the capability's JSON
metadata. `FileRef` exposes an opaque `id`, optional `name`, `mediaType` and exact
`size`; it has no body, bytes, URL or download method. The body stays outside the
sandbox and its 256 KiB bridge budget. Write stream methods with a `file` metadata
input accept that reference and return the completed import's ordinary data.
Core checks both providers' advertised limits and exact body length.

A reference belongs to its issuing Code, immutable version, run, generation and
mandate. It expires at the earlier of the provider's expiry and run-token deadline.
Only that run may spend it, once, even if two imports race or the first fails.
To recover after failure, inspect the destination's recorded outcome before
reading a fresh reference and repeating the intended import with the same
business idempotency key. A lost response does not imply that publication failed.

Core rechecks current policy and source access when redeeming, and the destination
checks its own access both when preparing and publishing the import. This example
tags mail only after publication. Streaming Actions retain the normal Code policy
and approval rules. Streams without the generic `file` input remain unavailable
to Code; [Binary streams](/en/docs/platform/capabilities#binary-streams) describes
the provider contract.

## Generate a file

Lasting Code can generate a file and pass its FileRef to a receiving app's
Action. Read the `core` SDK declarations for the current inputs:

| Helper | Output |
| --- | --- |
| `core.file.text.fromText.v1({ name, mediaType, text })` | UTF-8 file from valid Unicode text, CSV, Markdown, XML or JSON. |
| `pdf.render({ name, html, title?, headerHtml?, footerHtml?, page?, tagged? })` | PDF from offline HTML; scripts and remote resources are disabled. |
| `sheet.toCsv({ name, rows, delimiter?, bom? })` | UTF-8 CSV. Semicolon is the default separator; comma-separated files use dot decimals, other separators use the request locale. Text cells cannot become formulas. |
| `sheet.toOds({ name, sheets })` | OpenDocument spreadsheet of plain cells. Worksheet names are unique, at most 31 characters. |
| `finance.datev({ name, batch })` | DATEV CSV using stdlib's validation and exact amount strings. |
| `finance.sepa({ name, batch })` | SEPA SCT XML using stdlib's validation and exact amount strings. |
| `chart.render({ name, chart })` | SVG from the same checked chart description as capability views, including a title. |

Each generator calls an ordinary versioned Core read Query under
`core.file.*.v1`. The checker records its operation and `read` policy. File
generation does not start an effect; storing or sending belongs to the
receiving app's Action, with that app's access, review and idempotency rules.
An existing app export keeps its name if it collides with a helper alias; use
the corresponding `core.file.<helper>.<method>.v1` from the SDK in that case.

`core.file.text.fromText.v1` accepts `text/plain`, `text/csv`, `text/markdown`,
`application/xml` and `application/json`, optionally with `charset=utf-8`.
Media types and the charset are case-insensitive. It encodes valid Unicode text
as UTF-8 without adding a BOM or changing line endings. It does not validate
XML or JSON or escape CSV cells. Use `sheet.toCsv` for spreadsheet-safe CSV.
Other media types raise `CodeError` with `code_file_media_type` (415). Filenames
follow the other generators: no paths, control characters, `.` or `..`.
The optional shorthand `files.fromText` is available only when no app owns the
`files` export in the checking person's SDK. Use the Core path in shared projects:
app access can differ between people, so the shorthand can disappear when
another person checks the same source.

The text is retained in the run's call log like any Query input. The encrypted
ten-minute cache applies to the generated file, not to that retained input.

For example, use the canonical Core path to pass XML text to a receiving app:

```ts
import { app, core, imports } from "@sdk";

app.schedule({ cron: "0 8 * * 1", name: "weekly-xml" }, async c => {
  const file = await core.file.text.fromText.v1({
    name: "report.xml",
    mediaType: "application/xml; charset=utf-8",
    text: "<report><status>ready</status></report>",
  });
  await imports.import({ file, idempotencyKey: `weekly-xml:${c.scheduledAt ?? c.runId}` });
});
export default app;
```

```ts
import { app, sheet, imports } from "@sdk";

app.schedule({ cron: "0 8 * * 1", name: "weekly-file" }, async c => {
  const file = await sheet.toCsv({
    name: "weekly.csv",
    rows: [{ item: "Example", amount: 12.5 }],
  });
  await imports.import({ file, idempotencyKey: `weekly-file:${c.scheduledAt ?? c.runId}` });
});
export default app;
```

`imports` is a fictional receiving app with a write Action whose input names
`file`. Choose a compatible Action from the live SDK. Files offers
`file.save.v1` and Mail offers `draft.attachment.import.v1` as receiving
Actions; their existing confirmation and permission rules apply.

Generation input, including UTF-8 text, JSON escaping and metadata, fits the
ordinary 256 KiB capability request budget. In lasting Code,
`core.code.payload_bytes` also limits each complete normalized call to at most
32 KiB, including JSON formatting and operation metadata. Oversized input is
refused before generating a file. A run can attempt at most 64 files of up to
50 MiB each within a combined 250 MiB output budget. In-progress and failed generation reserve budget too. Calls outside a
Code run share the same limits per principal for ten minutes. The generated-file
cache is encrypted, single-use and expires after ten minutes; its run-bound FileRef
expires earlier when the run-token deadline does. Cancellation stops new work
and propagates to PDF rendering. PDF generation needs the operator's existing
Gotenberg configuration. Finance generation neither submits payments nor
claims bank acceptance or XSD validation.

## Pass a Gustav chat attachment to an app

`assistant.chat.file.read.v1({ chatId, path })` opens one exact file from the
person's chat as a read stream. Its generated SDK method returns the same
FileRef that a receiving Action's `file` input accepts. Use an ID and path
returned by the chat's file list; neither is a grant.

The read checks chat ownership, archive state, allowed tools and current Project
access when issuing the stream and again on transfer. It pins the file revision
and checks its size before loading bytes, up to 50 MiB. A different account,
changed or deleted file, expired stream or second use fails. The stream lives
ten minutes at most. The receiving Code host enforces its existing aggregate
transfer limits and keeps the FileRef local to that run.
Resource-owned Code cannot borrow a person's chat access.

### Save in Files or attach to a Mail draft

These one-off `code_run` examples use the current person's capability service.
Replace the example IDs with exact IDs from authorized readers. Each call has
its own idempotency key. Read the chat file again before each destination,
because one FileRef can be used only once.

Files accepts the storage-root entry target from `files.bases.list` and a path
relative to that base, as its other upload Action does. It saves up
to 50 MiB, with the same quota and versioning as an upload. The default
`onConflict: "error"` refuses a taken name. To replace, read the file's current
revision and pass `onConflict: "overwrite"` and `expectedRevision` with a new
key; replacement asks again. Creating a file may remember approval for its
storage base, except under an active public download share. This Action does
not run unattended.

<!-- chat-file-files-example -->
```ts
import { assistant, files } from "@sdk";

export default async () => {
  const file = await assistant.chat.file.read.v1({ chatId: "chat-one", path: "/report.csv" });
  return files.entry("Root001").file.save.v1({
    path: "Reports/report.csv", file,
    idempotencyKey: "save-report:chat-one:revision-one",
  });
};
```

Mail accepts the same FileRef and a current `draft.read` revision. It requires
write access and an available editor lock. Its limit is 100 MiB per attachment
and in total per draft, with the existing attachment count limit. Chat files
remain limited to 50 MiB. The Action uses the same `shared` policy as
`draft.attachment.add`; it never sends the message.

<!-- chat-file-mail-example -->
```ts
import { assistant, mail } from "@sdk";

export default async () => {
  const file = await assistant.chat.file.read.v1({ chatId: "chat-one", path: "/report.csv" });
  return mail.mailbox("Mbx001").draft.attachment.import.v1({
    draftId: "Drf001", expectedRevision: 2, file,
    idempotencyKey: "attach-report:chat-one:revision-one",
  });
};
```

Both Actions prepare a write stream and return the final receipt only after
publication. After a lost answer, inspect stream status before retrying with
a fresh chat FileRef and the same key. A completed Mail transfer replays its
original committed revision and never attaches twice. A cancelled Mail transfer
cannot resume: use a new key after confirming cancellation. An incomplete
transfer must be cancelled before a new one; abandoned Mail uploads are
reclaimed by its existing upload cleanup.

For chat-attachment integration, the one-off chat host must invoke this Query
through its current person's capability service. The existing stream dispatcher
supports registering that read stream as a run-local FileRef and accepting it
in a destination SDK write call. Automatic attachment selection in the chat
host is a separate integration step.
This adds no URL, bearer credential or separate file-download endpoint.

## Return a page

Start with a page:

```sh
cld code init --title 'Workshop' --owner-type work-shop.workshop --owner-id workshop-owner
cld code sdk pull ./code/work-shop/workshop-owner
cld code check ./code/work-shop/workshop-owner
```

Resource- and app-owned projects start with a page in `code.ts`; personal
projects start with a schedule and can add routes and pages the same way.

A page is HTML. Write it with the `html` tag from `@sdk` and return it from
the route directly, or use `c.html(page, status)` to set its HTTP status. No build
step is needed. The kit's classes style it, free `<style>` and `<script>` are allowed, and Cloud shows it in a
sandboxed frame.

<!-- code-page-example -->
```ts
import { app, html } from "@sdk";

const items = [{ item: "Chair", status: "In repair", count: 2 }, { item: "Lamp", status: "Ready", count: 5 }];

app.get("/", () => html`
  <title>Workshop</title>
  <main class="page">
    <h1>Workshop</h1>
    <p class="muted">As of 09:40</p>
    <div class="stats">
      <div class="stat"><span>Received</span><strong>128</strong><small>114 last week</small></div>
      <div class="stat"><span>Ready</span><strong>${items.filter(row => row.status === "Ready").length}</strong></div>
    </div>
    <section class="section">
      <h2>Items</h2>
      <table class="table">
        <thead><tr><th>Item</th><th>Status</th><th class="num">Count</th></tr></thead>
        <tbody>${items.map(row => html`<tr><td>${row.item}</td><td>${row.status}</td><td class="num">${row.count}</td></tr>`)}</tbody>
      </table>
    </section>
    <form method="post" action="./find" class="section row">
      <label class="field"><span>Barcode</span><input name="barcode" required></label>
      <button class="btn primary">Find</button>
    </form>
  </main>
`);
app.post("/find", async c => {
  const form = await c.req.formData();
  return c.redirect(`/items/${encodeURIComponent(String(form.get("barcode") ?? ""))}`);
});
export default app;
```

Every `${value}` is escaped for text and quoted attributes. A value is text,
a number, an `html` part or a list of them; `false`, `null` and `undefined`
insert nothing. Objects, dates, promises and functions are type errors, and a
route fails with `code_html_value` when one arrives anyway. `raw(text)` inserts
markup the Code wrote itself without escaping. `inlineJson(value)` writes data
that stays data inside `<script>`. A string is never a page. The page's own
`<title>` names it in the Cloud header and the browser tab; without one, the
Cloud's name stands there. A page is at most 128 KiB of HTML.

### The frame

Cloud never serves the page as a document of its own origin. It puts the HTML
into an `iframe` with `srcdoc` and `sandbox="allow-scripts allow-forms"`, so
the page runs in an opaque origin: no Cloud cookie, storage or DOM, no popup,
and no navigation of the Cloud window. Its policy comes before the page's
first byte:

```text
default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' <kit> <fonts.css>;
img-src data: blob:; font-src data: <fonts>; media-src data: blob:; connect-src 'none';
form-action 'none'; frame-src 'none'; worker-src 'none'; object-src 'none';
manifest-src 'none'; base-uri 'none'; webrtc 'block'
```

`<kit>`, `<fonts.css>` and `<fonts>` are `/public/code-kit/`,
`/public/fonts.css` and `/public/fonts/` of the public Cloud origin.

`webrtc 'block'` stops peer connections, which do not go through `connect-src`.
Browsers ignore it until they support it; current Chromium and Firefox do not
yet.

The page reaches no network of its own. Images are `data:` URLs or inline SVG. The frame
sits in a wrapper document of the Cloud without scripts, whose policy is
`frame-src 'none'`. So the frame cannot navigate itself anywhere either, and a
blocked navigation sends no request. The gateway's `frame-ancestors 'self'`
keeps every Cloud page out of the frame. The page's links, forms and `fetch`
calls reach this Code's own routes as the viewer, through Cloud; nothing else
leaves the frame.

### Plain web code in the frame

A page is a plain web page: HTML, CSS and, with a script grant, JavaScript.
There is no Cloud API to learn. Cloud's own script in the frame, which the page
never calls, takes the page's requests to the Cloud page around the frame,
which sends them to this Code's own routes as the viewer, with the session's
CSRF token:

Addresses are relative to the page, as on any website: from `/code/<code-id>/`,
`./orders` is this Code's `/orders`, and from `/code/<code-id>/orders/A100`,
`../` leads back to its root. An address that starts with `/` names the
Cloud's root, outside this Code. The Code's root without its slash moves to
`/code/<code-id>/`.

- `fetch("./api/items")`, `fetch("./save", { method: "POST", body })`: a real
  `Response` with its status, `content-type`, `url` and `redirected`. A route's
  page answers as HTML text. Bodies are text, JSON, URL-encoded forms or a
  `FormData`'s text fields, up to 8 KiB; answers up to 512 KiB, read whole, not
  streamed. `AbortSignal` cancels.
- `<a href="./orders">` and `<form method="get|post" action="./save">`, also
  `form.submit()`: the browser validates the fields (`required`, `pattern`,
  `min`, `maxlength` …); the answer becomes the next page, a redirect opens its
  page, and Back returns. A data answer shows as text.
- `<a href="./export.csv">` to a route that answers with
  `c.file(body, { name, type })`: the browser downloads the file under its name.
  A form answered with a file does the same. File bytes never enter the frame;
  Cloud hands the existing run to the browser without executing the route again.
  `fetch("./export.csv")` retains its answer bound and fails with
  `code_answer_too_large` if the file is too large.
- `<meta http-equiv="refresh" content="5">` loads the page again after five
  seconds, for example while an export is prepared.
- `confirm()` and `alert()` show Cloud's dialog and notice, which name the
  page. `confirm()` returns `false` at once; when the viewer agrees, Cloud
  repeats the click or submit that asked, and then it returns `true`. The yes
  holds only for the request the page would have sent when it asked; if the page
  changes it, Cloud sends nothing and says so. So ask
  inside a click or submit handler, as in
  `<form onsubmit="return confirm('Delete order A1?')">`. `prompt()` returns
  `null`; ask with a form instead. The browser's own dialogs never open. Like
  every handler, the question runs only on a route with `{ scripts: true }`;
  without it the form sends without asking, so ask on a page of its own instead.
- A link to another `https:` site opens in a new tab after the viewer agrees in
  a Cloud dialog that names the page.

Every other address fails as a network error does: other sites, other Codes,
other pages of the Cloud. A page's own calls to other services belong in its
routes on the server. `location.href = …`, `location.assign()` and
`location.reload()` do not navigate in the frame; use a link, a form or the
refresh tag. `XMLHttpRequest`, `WebSocket` and `EventSource` stay closed.
The frame is as tall as its content and follows the Cloud's theme. Loading
styles does not reload the page or reset its script state.

Limits: 4 requests at a time and 60 per minute, plus hosting's own
per-visitor limit; 10 Cloud notices per minute about failed navigations.

### The kit

Cloud loads the kit into every page's frame: Cloud's v2 design tokens on the
root, light and dark, Onest and a dozen classes. Free `<style>` is
allowed; use the tokens, such as `var(--k2-text)`, `var(--k2-muted)`,
`var(--k2-line)` and `var(--k2-surface)`, so the page follows the theme.

| Class | Use |
| --- | --- |
| `page`, `page narrow` | The page's column, wide or at the reading measure |
| `muted` | A quiet line |
| `section` | A topic with an `h2`; a line parts it from the one before |
| `grid` | Parts side by side while each keeps 280 px |
| `stats`, `stat` | Key figures: `<div class="stat"><span>Label</span><strong>12</strong><small>Note</small></div>` |
| `table`, `num`, `scroll` | A data table, right-aligned numbers, a wrapper that scrolls sideways |
| `btn`, `btn primary`, `btn danger` | Buttons and link buttons |
| `field`, `error`, `row` | A label around a field, the error under it, fields or buttons in one line |
| `badge`, `notice` | A short state and a message, with `data-tone="ok"`, `warn`, `bad` or `info` |

Core serves the kit below
`/public/code-kit/` with content-hashed names, and the frame's policy allows
exactly that path for styles, `/public/fonts.css` and `/public/fonts/` of the public Cloud
origin (`app.url`).

### Where a page appears

Each route decides where its pages stand; there is no setting for the whole
Code.

- **A members' route** (without `public`) appears inside the Cloud layout, like
  every Cloud page, in the app card every app has from 768 px, without a
  sidebar. Signed-in members see it in their workspace, with the icon bar and
  their apps. Someone who opens it in a browser without a session goes to
  sign-in and comes back to it.
- **A public route** (`{ public: true }`) stands in the frame of the Cloud's
  visitor pages, the same one sign-in and shared files use, for everyone who
  opens it, signed-in members included: the Cloud's logo and name on top, the
  page as one card in a column up to 640 px wide (the full width less 16 px
  edges on a phone) with the label as its top row, and the footer with the
  legal links, language and theme. The page knows no viewer there (`c.user` is
  `null`), so a member sees exactly what visitors see. The column starts right
  under the frame's top edge, so an answer shorter or longer than its form
  moves nothing above it.
- **`{ layout: "plain" }`** draws the route's pages alone, filling the window,
  with only the label floating over the page above its bottom edge: for a
  screen you hand out or hang up, such as an information board, public or not.

Every Code page, wherever it stands, carries a label: in a footer at the
bottom edge of the workspace, floating at the bottom of a plain page, and as
the card's top row in the visitor frame, so visitors read it before the page.
Cloud draws it outside the page, so a page cannot hide, move,
restyle or word it. It says whose page it is, decided per viewer on the server:
everyone sees an app by its name and a mailbox or place only by its type; a
person's name only members of the Cloud see, while visitors without an account
and guests see that someone built the page. On every Code page the same label says not to
enter passwords there, without a press: any page can draw a field at any time. A press opens a card: what Cloud
checks, the automation and its running version for people who may see the
Code, what Cloud passes to the page about the account (nothing on a public
route), and for members **Report page**, which reaches the Cloud's
administrators and never the owner
([Reported pages](/en/docs/operations/code-administration#reported-pages)).
The card asks Core when it opens, admitted like the page itself, and says so
when a newer version runs by now. A page can draw any field, so the label and
the frame's edge stay outside its reach; Cloud never asks for a password inside
a Code page.

This public survey in personal Code files each answer as a Space task.
A public route has no visitor, so it checks something else, here the closing
date; it reads and writes with the Code's rights and shows only the form:

<!-- code-survey-example -->
```ts
import { app, html, raw, spaces, type CodeHtml } from "@sdk";

// Fictional Space ID; read the real one with spaces.space.list and keep it as a constant.
const SPACE_ID = "Spc001";
const space = spaces.space(SPACE_ID);
// The last day for answers (UTC).
const CLOSES = "2026-12-31";
const RATINGS = ["5", "4", "3", "2", "1"];
type Answer = { rating: string; comment: string };
const isClosed = () => new Date().toISOString().slice(0, 10) > CLOSES;

// The page's own look on the visitor card: 24 px inside (16 px in a narrow frame), room between the questions, the
// browser's own choices in the Cloud's accent colour and a text field for a few lines.
const page = (body: CodeHtml) => html`
  <title>How was the workshop?</title>
  <style>
    .page { padding: 24px 24px 28px; }
    @media (max-width: 479px) { .page { padding: 20px 16px 28px; } }
    .field + .field { margin-top: 20px; }
    fieldset.field { min-width: 0; margin: 0; padding: 0; border: 0; }
    legend { margin-bottom: 6px; padding: 0; color: var(--k2-text-2); font: 500 13px/20px var(--k2-font); }
    .choices { display: grid; gap: 6px; }
    .choices label { display: flex; align-items: center; gap: 8px; cursor: pointer; }
    input[type="radio"], input[type="checkbox"] { width: 16px; height: 16px; margin: 0; accent-color: var(--k2-primary); }
    textarea { min-height: 84px; }
  </style>
  <main class="page narrow">
    <h1>How was the workshop?</h1>
    ${body}
  </main>
`;
const survey = (token: string, answer: Answer, errors: Partial<Answer> = {}) => page(html`
  <p class="muted">Two questions, no sign-in needed</p>
  <form method="post" action="./answer/${token}">
    <fieldset class="field">
      <legend>How useful was it? (5 = very)</legend>
      <div class="choices">
        ${RATINGS.map(rating => html`<label><input type="radio" name="rating" value="${rating}" required ${rating === answer.rating && raw("checked")}>${rating}</label>`)}
      </div>
      ${errors.rating && html`<small class="error">${errors.rating}</small>`}
    </fieldset>
    <label class="field"><span>What should we change? <small class="muted">optional</small></span>
      <textarea name="comment" aria-invalid="${errors.comment ? "true" : "false"}">${answer.comment}</textarea>
      ${errors.comment && html`<small class="error">${errors.comment}</small>`}
    </label>
    <button class="btn primary">Send</button>
  </form>
`);
const closed = page(html`<p class="notice" data-tone="info">The survey has closed. Thank you for your interest.</p>`);

// Public: the page stands in the frame of the Cloud's visitor pages, for everyone who opens it.
// A public route never sees who is signed in: c.user is always null, also for signed-in visitors. A page that
// recognises its visitors leaves out public; then every signed-in member sees it and c.user names them.
app.get("/", () => (isClosed() ? closed : survey(crypto.randomUUID(), { rating: "", comment: "" })), { public: true });

app.post("/answer/:token", async c => {
  // The check: answers count only while the survey is open.
  if (isClosed()) return closed;
  // A changed address starts a new form.
  const token = /^[0-9a-f-]{36}$/.test(c.req.param("token")) ? c.req.param("token") : crypto.randomUUID();
  const form = await c.req.formData();
  const answer: Answer = { rating: String(form.get("rating") ?? ""), comment: String(form.get("comment") ?? "").trim() };
  const errors: Partial<Answer> = {};
  if (!RATINGS.includes(answer.rating)) errors.rating = "Choose a rating.";
  if (answer.comment.length > 1000) errors.comment = "Keep it under 1,000 characters.";
  if (Object.keys(errors).length) return survey(token, answer, errors);
  await space.task.create({
    title: `Workshop feedback: ${answer.rating} of 5`,
    ...(answer.comment ? { description: answer.comment } : {}),
    idempotencyKey: `survey:${token}`,
  });
  return page(html`<p class="notice" data-tone="ok">Your answer arrived. You can close this page.</p>`);
}, { public: true });

export default app;
```

## Who may see what a page read

A route reads with the Code's rights, but Cloud delivers its answer only to a
visitor who may read every resource the route read. Cloud collects these reads
from the run itself, also for IDs the route chose at runtime:

- the target and each ref of a Query that succeeded;
- a resource that an app-wide Query names in its input: the `id` of a type's
  reader such as `pulse.base.read`, and fields the app declares as
  `inputRefs`, such as `baseId` of `pulse.sql.run`.

Before the answer leaves, Cloud asks each type's reader with the visitor's own
access. If one says no, the visitor gets the shared **No access** page and a
script gets `403 { "code": "code_page_access_denied" }`. If a reader does not
answer, the visitor gets the error page with **Try again** and a script gets
`503 { "code": "code_page_access_unavailable" }`. The page never names the
resource. Actions are writes and stay outside the check, so a form may still
write to a resource that its visitors cannot read.

On a member route, Cloud checks only these named resources. Data that a Query
reads without a target, ref or type reader stays the handler's job: lists and
searches, app-wide reads such as a message body by its ID, and data the Code
stored earlier in its own database. Check `c.user` as shown above, and prefer
an app's target form where it offers one.

`{ audience: "owner-data" }` on a route turns the check off on purpose:
everyone who opens the route sees what the Code read with its owner's rights.
The manifest records it with the `owner_data` policy classification, which
needs administrator approval by default; the administrators see it in the
approval review.
A public route has no visitor who could read anything, so a public route that
calls any app Query, a list or search included, needs `owner-data`. So does a
public route that reads the Code's own database, because the database outlives
versions and may hold app data copied earlier; the Code's own files and AI calls
without a resource do not count. A Code version that has a database and a public
route without `owner-data` does not pass the check. An app can keep its data off public routes
entirely with `code.publicRoutes: false`; the checker then refuses such a
version, and Cloud refuses the answer. Pulse does this.

```ts
// Every signed-in member sees this report, including people without access to the base.
app.get("/report", () => report(), { audience: "owner-data" });
```

## Call operations on a handle

For a provider that declares a `workshop` Type and an `item.create` Action
with `target: "workshop"` and `idempotency: "required"`:

```ts
import { app, owner, work_shop } from "@sdk";

const destination = work_shop.workshop("workshop-finance");

app.schedule({ cron: "0 8 * * 1", name: "weekly-review" }, async () => {
  await destination.item.create({
    title: "Weekly review",
    idempotencyKey: "weekly-review:2026-11-02",
  });
});

export default app;
```

Without `sdkExportName`, `work_shop` is the export for app ID `work-shop`. Hyphens become
underscores; reserved export names receive an underscore prefix, such as
`default` → `_default`. The generation manifest records the mapping.

A handle offers only operations whose `target` is its Type. An operation
without a target belongs directly to `work_shop`, such as
`work_shop.catalog.list({})`. Method paths preserve the
operation's local ID: `item.create` becomes `.item.create(...)`. A callable
method can also have child methods, such as `.keep(...)` and `.keep.release(...)`.
A resource factory can share a namespace with app methods: `customers.customer(id)`
returns a handle while `customers.customer.search(...)` calls an app Query.
The callable node carries both contracts. Generation rejects an app method whose
full path equals a factory and top-level `id` or `type` paths. A resource Type
named `app` keeps its typed `.app(id)` factory beside direct app methods.
The zero-argument `.app()` factory is removed.
Use string literals for element access, such as `core["ai"].generate(...)`;
computed keys are rejected. Keep app namespace aliases as inferred constants,
such as `const ai = core.ai;` then `await ai.generate(...)`. Resource handles and
factories can also use inferred `const` aliases. Pass handles as declared refs
into SDK calls. SDK values cannot be structurally erased through unions, type
annotations, casts or helper arguments; pass data to a helper and call the SDK
inside it. Methods themselves must stay attached to their namespace.
`owner` is the fixed resource or application handle supplied when generating
resource-owned Code. A handle grants no access: the dispatcher and the owning
application check permissions on every call.

All Code modes accept string IDs, including values from Query results and
dynamic templates. Literal IDs remain visible in checker review evidence;
dynamic ones retain only their Type there. The target checks the account's
current rights at execution. A handle or setting that names a target grants
no access.

## Omit empty inputs and reuse named types

When an operation requires no input fields, additional targets or retry key,
call it without an argument: `spaces.space.list()`. Passing `{}` remains valid.
Required fields, refs and `idempotencyKey` still require an input object.

Each operation exports types named after its application and local path, such
as `Mail_Message_ReadInput` and `Mail_Message_ReadData`. Import them from `@sdk`
for helper parameters. Their concise JSDoc describes the operation and its fields.
Repeated schemas are declared once and referenced across operations. Nested
structures can share a declaration even when their field descriptions differ;
shared shapes keep the first concise set of field descriptions. Operation root
types retain their own field documentation.
Names retain the app and path boundaries, independently of catalog order.
Hyphens and underscores in IDs are encoded as `$h` and `$u`.
The numbered `InputN` and `DataN` declarations remain compatibility aliases;
prefer the named types because numbers depend on the selected catalog.

Every Universal Search Query shares three declared types instead of its own copy:
`CodeSearchResults` for its hits, `CodeSearchLookupInput` for a search Query
that answers lookups (`refs`), and `CodeSearchInput`, the same input without
`refs`, for every other search Query. The input type of a search Query
therefore tells whether it can describe known resources.

## Read query results and follow cursors

Queries returning domain data resolve to `CodeQueryResult<T>`, with typed
`data` and optional `page` from the capability result envelope:

```ts
type CodeQueryResult<T> = {
  data: T;
  page?: { hasMore: true; nextCursor: string } | { hasMore: false };
};
```

Use `const { data, page } = await handle.list(input)`. This applies to all
Queries returning domain data, including reads and AI calls. Streaming reads
return their existing `FileRef`; Actions return their domain data directly.
Existing Code that reads Query fields directly must read them from `data` and
pull the current SDK before checking and publishing again.

For a paginated Query, pass `page.nextCursor` unchanged as the next input's
`cursor`. Stop when `page` is absent or `page.hasMore` is false. Choose an
explicit page or item budget for the task; each page consumes one ordinary
capability call from the existing per-run limit. Reaching that limit fails
with `code_call_limit`; pagination never resets it.

For example, this helper reads at most three pages from a fictional workshop
provider's `stock.list` Query:

<!-- code-query-pagination -->
```ts
import { work_shop } from "@sdk";

export default async function readStock() {
  const workshop = work_shop.workshop("workshop-finance");
  let cursor: string | undefined;
  const rows = [];
  for (let pageNumber = 0; pageNumber < 3; pageNumber++) {
    const { data, page } = await workshop.stock.list({ cursor });
    rows.push(...data.rows);
    if (!page?.hasMore) return { rows, complete: true };
    cursor = page.nextCursor;
  }
  return { rows, complete: false, cursor };
}
```

`complete: false` lets the caller distinguish a deliberately capped read from
an exhausted list. The same envelope applies to built-in Queries such as
`mail.conversation.list` and `spaces.task.list`; their generated inputs and
domain data retain each provider's own schema.

## Supply additional targets and retry keys

If an Action declares `refs: { destination: "workshop" }`, pass another
workshop handle as `destination`. A plain ID or `{ type, id }` object does not
satisfy the handle type.

```ts
await owner.item.move({
  itemId: "item-in-owner",
  destination: work_shop.workshop("workshop-finance"),
});
```

The SDK removes ref fields from domain input and writes their coordinates into
`call.refs`. It similarly lifts an Action's `idempotencyKey` into
`metadata.idempotencyKey`. The key is required when the Action declares
`idempotency: "required"`. Actions with `idempotency: "none"` reject a key,
matching the dispatcher contract. Choose a stable key from
the business operation, such as a message ID and revision. Keys are trimmed,
contain 1–200 visible ASCII characters, and cannot contain spaces. Repeating a key
has the platform's existing idempotency retention of at least 24 hours.
All Actions, including chat delivery and chat turns, use the same scope:
acting user or service account, capability and key, across runs. Personal Codes of one owner share this scope; prefix keys with the Code or business process and the intended occurrence.

Methods resolve the operation's domain `data`, typed from `dataSchema`.
Bridge refusals reject the promise; catch a failure only when the Code can
recover. Read streams return opaque `FileRef` values; write streams need a `file` input.
Other write streams, Actions marked `code: false`, and app-only Queries are
absent from the SDK.

## Choose the execution mode

| Mode | Handle IDs | `app` | `owner` |
| --- | --- | --- | --- |
| `resource` | Dynamic strings allowed | Available | Required fixed resource or app |
| `personal` | Dynamic strings allowed | Available | Absent |
| `code_run` | Dynamic strings allowed | Absent | Absent |

`code_run` uses the same operation signatures for one chat execution. It has
no schedule registrations, version or owner. The chat execution path still
asks for writing Actions as required by the normal approval policy.

## Handle SDK errors

SDK calls reject with `CodeError`, imported from `@sdk`. `KnownCodeErrorCode`
lists platform codes; `CodeErrorCode` also accepts application-defined strings.
Error strings keep their existing values. The checker still reports
`code_code_false` and additionally supplies `aliases: ["code_false"]`.
Checker messages follow the request locale (English fallback); codes do not.
An unknown operation includes an “exists under `<path>`” hint when that
operation is available at another SDK path.

`CodeError` extends `Error`
and exposes `{ code, status, message, details }`. Compare lowercase snake_case
`code`, rather than parsing `message`. A target's 403 and 404 remain distinct
in `status`; local validation uses 400 and unavailable transports use 503.
`details` is null or safe structured metadata, such as an undeclared origin.

## Schedule a recurring local time

For a recurring local time, declare the cron expression and an IANA time zone
on the first argument. Keep the declaration at module level and use constants,
including imported `as const` objects:

```ts
app.schedule({ cron: "0 9 * * 1", timeZone: "Europe/Berlin", name: "weekly-report" }, async () => {
  // Runs at 09:00 in Berlin, including after a daylight-saving change.
});
```

Use one schedule object: `{ cron | at, timeZone?, name, title? }`. Without
`timeZone`, Core uses the Cloud instance's default time zone (`app.timezone`,
configured in Administration). Put `name` and `title` in this same object. A local minute skipped by the spring clock
change does not run, and a repeated autumn minute runs once, at its first
occurrence. The checked manifest retains the declared `timeZone`.

The handler receives `{ runId, scheduledAt, input }`. `runId` identifies the
same durable run on retries. `scheduledAt` is the original tick's ISO instant,
retained when explicitly rerunning a failed tick,
or `null` for a manual start. `input` is the manual `core.code.run` input,
or `null` for a tick. Use `scheduledAt` in occurrence keys so a delayed retry
keeps the original identity; use `runId` for a distinct effect per manual run.

## Run once at a chosen time

Pass an absolute date-time and an IANA time zone instead of a cron string:

```ts
app.schedule({ at: "2026-12-01T09:15:30+01:00", timeZone: "Europe/Berlin", name: "summary-once", title: "Send summary" },
  sendSummary);
```

The declared fields must be constants. `at` includes seconds and `Z` or a numeric UTC offset and
selects the exact instant; optional `timeZone` controls its displayed local
time and otherwise inherits `app.timezone`. The handler registers when the module
loads and runs only when Core admits the due entrypoint. A changed date needs
a new checked version and activation. Keep the name to retain the automation's
identity. Manual starts remain available independently of its scheduled run.

Core admits a due one-time schedule on its next recovery pass, normally within
five seconds. It can recover it after downtime for seven days. Older dates do
not run automatically. The run has the same retry and approval rules as a cron tick. If its previous
run is queued or running, the one-time date stays pending until that run ends
or the recovery window expires. A consumed date does not run again after a restart or version
activation. The automation list shows its `at`, `timeZone`, and a null
`nextRunAt` once consumed or expired.

## Start a new Gustav chat

Use `core.ai.chat.create({ title, project?, idempotencyKey })` to create an empty
personal chat. The title contains 1–120 characters and remains unchanged by
the first message and automatic enrichment. Titles made only of controls or
invisible format characters are rejected; direction controls are removed and
emoji joiners are preserved. An optional `project` is a
`{ type: "core.ai.project", id }` ref to a Project the owner can currently read.
The result is `{ chat: { type: "core.ai.chat", id }, open }`.

```ts
const created = await core.ai.chat.create({
  title: "Weekly briefing",
  idempotencyKey: "weekly-briefing-chat",
});
await core.ai.chat(created.chat.id).send({
  text: "Prepare my weekly briefing in this chat.",
  idempotencyKey: "weekly-briefing:first-message",
});
```

Creating a chat uses `silent_you`; it does not run a model or consume an AI
turn. `send` is a separate Action with its own key and AI admission. The same
creation key and input recover the original active chat for the same person,
including across different Codes. Gustav derives its key from the conversation
and tool call, so it deduplicates only approval or replay of that same tool call.
Changed input returns `IDEMPOTENCY_CONFLICT`. An archived or deleted result
returns `chat_unavailable`; replay never creates a replacement. Use a new key
when the person intends another chat.

When passed as an `ai.generate` tool, creation lets the model choose titles and
create chats within the run’s existing call and tool-round limits. Supply the
Action directly in Code when its title and creation key must stay fixed.

Creation uses the same source-authority and chain checks as `send`: unrestricted
person sessions, person-initiated Gustav turns and personal Code are allowed.
App sessions and tool-limited source chats return `source_restricted`. A turn
started by Code or another chat cannot create a chat (`chat_chain_forbidden`).
Service accounts cannot create personal chats. Gustav asks the person the first
time and can remember their choice through the normal `silent_you` approval.

## Write to your Gustav chat

When Gustav uses `ai.chat.send` from one chat to another, Cloud adds a completion
activity to the source chat after the target turn ends. It distinguishes success,
failure and cancellation and links to the result. The activity starts no new
turn; it is not another message sent through the SDK. Personal Code keeps reading
its send receipt through `ai.chat.read` to inspect progress and the answer.

Personal Code can write to its currently bound chat with `chat.send`. Code
created through `code_init` starts bound to the chat where Gustav created it:

```ts
import { app, chat } from "@sdk";

app.schedule({ cron: "0 9 * * 1", name: "morning-briefing" }, async ({ runId }) => {
  await chat.send({
    text: "Prepare my morning briefing using these facts.",
    context: "Fictional source data",
    idempotencyKey: `morning-briefing:${runId}`,
  });
});
export default app;
```

`chat.send` has exactly the same input and result as `core.ai.chat(id).send`.
The `chat` export is available only for personal Code, when the live catalog
offers `core.ai.chat.send`; resource Code and one-off `code_run` do not export it.
The binding is read at each call, so choosing another chat needs no source
change, new version or administrator approval. The chat's Project, model and
files determine the resulting turn. Admission checks the binding revision again
under the Code row lock. A changed revision returns `chat_busy` (409) before
queuing; retry with the same idempotency key to use the current binding.
Already queued messages keep their target.
The binding is a default destination; explicit chat handles remain available.
Saved Code calls Send directly with fixed instructions; it cannot pass
`chat.send` to `ai.generate` or `ai.decide` as a model-controlled tool.

Only the personal owner may change the binding; a shared Code editor cannot.
Read its revision and state through
[`code.chat_binding.read`](/en/docs/platform/code-data-model#choose-a-personal-codes-chat).
`chat_unbound` means that no chat is bound. `chat_unavailable` means that the
bound chat was archived or deleted, or is no longer the owner's active chat.
Both return HTTP 409 during bound-chat resolution, before queuing a message.
Choose another own active chat or restore the
archived chat. When the running version, or the newest version before activation,
uses `chat.send`, a missing, archived or deleted bound chat supplies the
`chat_missing` attention reason and a recoverable notice on the Code page and in
Waiting for you. This also applies before the first binding. Code that does not
use `chat.send` needs no bound chat.
Explicit chat handles return `NOT_FOUND` (404) for missing, archived or foreign
chats, keeping those targets hidden. If a resolved bound chat becomes unavailable
during preparation, the subsequent chat lookup also returns `NOT_FOUND`.

The checker records `chat.send` as `core.ai.chat.send` with dynamic target
`{ type: "core.ai.chat", id: null }`; normal policy, authority and chain checks
still apply. At runtime, `chat` is an ordinary chat handle whose fixed ID is
`CODE_BOUND_CHAT_ID` (`"bound-chat"`, exported by `@k2b/cloud/code`). Send resolves
the current binding for a personal Code run; the bridge uses its normal call
shape. Explicit use of this reserved ID also counts as a dynamic target. For fake test fixtures, match
`target: { type: "core.ai.chat", id: "bound-chat" }`; no real chat is looked up
during testing.

Use `core.ai.chat(chatId).send` to write one exact message to an owned active
chat. Gustav answers using the person's current model grants, tools and approval
rules. Discover the actual chat ID and generated handle first:

```ts
import { app, core } from "@sdk";

app.schedule({ cron: "0 9 * * 1", timeZone: "Europe/Berlin", name: "morning-review" }, async ({ runId, scheduledAt }) => {
  const sent = await core.ai.chat("Chat23").send({
    text: "Review my open work and prepare a short plan in this chat.",
    idempotencyKey: `morning-review:${scheduledAt ?? runId}`,
  });
  console.log(sent.id, sent.status);
});
export default app;
```

`Chat23` is fictional. `text` contains 1–10,000 characters after trimming;
optional `context` contains at most 10,000 characters of untrusted source data.
Keep instructions in `text` and changing facts in `context`. Saved Code must
supply the input object directly at the call site. Its `text` must be a string
literal or a const string initialized from fixed literals, including named imports of
const strings. Event fields, query results, model output, mutable strings and
dynamic templates are rejected with `code_chat_text_fixed`, even when a type
assertion claims they are literals. Put those values in `context`. One-shot
`code_run` calls are exempt from this static rule. Saved Code also cannot
bind Send as a model tool, since the model would choose the instruction. For a prepared
number, ask Gustav to confirm the supplied data in one sentence, without a new
calculation. Every send can start an AI turn and incur its normal costs.

The Action returns `{ id, chatId, status, reason, origin }` promptly. Status is
`queued`, `running`, `waiting`, `done`, `failed` or `cancelled`. A busy chat keeps
the message in its existing queue, without consuming the person's draft. Read
one later snapshot with `core.ai.chat.read({ id: "Chat23", message: sent.id })`;
the Query returns `{ data: { chat, view, messages, message } }`. The canonical
reader's `view` supplies the authorized title and permission. An automatic budget
stop remains in `messages` with `safetyStop.reason` (`model_calls`, `input_tokens`, `output_tokens` or `repeated_error`)
and a localized notice in `text`. This also covers Code-authoring stops and
keeps every returned message text nonempty. Finish the Code run
when a person must answer; do not poll for approval.

One required key identifies the intended message across Code runs for the same
account and operation. Repeating it recovers the accepted message; the dispatcher
may replay its admission response. Use `ai.chat.read` for current state. Changing
text or context under that key returns `idempotency_conflict`. The accepted
receipt keeps its original destination after a chat-binding change, queue
removal, or a later budget refusal. A new destination needs a new key.

Sends from Code and from other chats have 32 pending places per chat, separate from
the person's composer queue. Each source Code or source chat can occupy one
place in a destination chat. Further sends return `chat_busy`; use a later
scheduled run to try again. Cloud rechecks ownership, source authority, enabled
Code and allowances when the message starts. A failure at this point is final
for that message, releases its place, and lets the next queued message start.
Re-enabling Code does not restart failed messages. The person may remove a
waiting automation message, but cannot edit or retry it.

An unrestricted signed-in person, a person-initiated Gustav turn and personal
Code may send to that person's active chat. App sessions and source chats with
an `allowedTools` ceiling return `source_restricted`. Service accounts and other
people's chats are refused. A turn initiated by Code or another chat cannot send
again (`chat_chain_forbidden`). Retry, resume and queue promotion preserve the
original initiator; missing trigger information never grants chaining authority.

Only `ai.generate`, `ai.decide` and `ai.chat.send` count as Code AI operations.
`send` qualifies for automatic `ai_chat_you` only with a positive reference price
and a fully reserved turn maximum. Zero-priced and unpriced models stop with
`host_rejected` and a localized explanation naming the automation and model.
An administrator can configure the model's reference price.
See [Code policy](/en/docs/platform/code-policy#ai-in-a-personal-chat).
Chat reads use `read`. A priced Code-started turn uses `ai_chat_you` and
reserves its whole maximum against the Code and owner daily limits at execution.
The maximum includes 192,000 input tokens, one 32,000-token call for the last
round's estimation margin, and 12,000 output tokens. Compaction shares the
allowance. A missing context window refuses a priced turn. The Code
mandate never passes to the target chat's tools.

## Name an automation

Give a schedule a stable name for manual execution and an optional readable
title in the schedule options object:

```ts
app.schedule({ cron: "0 8 * * 1", name: "weekly-review",
  title: "Weekly review",
}, weeklyReview);
```

`title` is optional. It is trimmed, must contain 1–200 characters, and must be
one line of plain text without HTML markup or control/format characters.
Cloud displays it as escaped text. Declare a constant title; imported options
need literal types, for example `as const`. The title appears wherever people
see the automation; without one, Cloud names it by what starts it (an event
and its place, a page's method and path, or a schedule's time) and otherwise
shows its identifier. Changing a title
creates a new checked version with the usual review and activation rules.
Titles need not be unique; the stable name identifies the automation.

Names contain letters,
digits, dots, underscores or hyphens, start with a letter or digit, and must be
unique in the module. Keep the name across versions to identify the same task.

## React to resource events

Personal, resource-owned and app-owned Code can react to a declared automation
event at a place its executing account can read. Pass a handle from the flat
SDK to select the place:

```ts
import { app, spaces, notebooks } from "@sdk";

app.on(spaces.space("Spc001"), "spaces.item.due", async event => {
  // Read the task through spaces.item.read({ id: event.subject.id }).
});
app.on(notebooks.notebook("Ntb001"), "notebooks.note.created", async event => {
  // event.place is the notebook; event.subject is the new note.
});
export default app;
```

Use event names offered by the generated SDK. The event must declare the
handle's type as its place. Event names and place IDs must be constants at
module level. One handler per event and place is allowed; combine rules for
that pair inside its handler. The same event may have handlers at several
places. Events without a place and declarations with `automation: false`
cannot start Code.

Without a handle, `app.on(event, handler)` still uses the resource that owns
this Code. For example, mailbox Code can keep
`app.on("mail.message.received", handler)` unchanged. Personal Code has no
implicit place and must supply a handle.

Give an event automation a short display title with a literal options object
before its handler. Both forms support it:

```ts
app.on("grids.v2_record.saved", { title: "Calculate VAT" }, async event => {
  // Prepare amounts when an invoice record was saved.
});
app.on(spaces.space("Spc001"), "spaces.item.due", { title: "Prepare reminders" }, async event => {
  // Read the due item.
});
```

The title is checked as plain text, at most 200 characters. It does not change
the event, its resource, grants or stable entrypoint. Localize the title when
generating a template source.

The handler receives the typed reference envelope: `id`, `type`, `version`,
`source`, `time`, `subject`, `place`, optional `cause`, and `data`. Data stays
reference-only; the event grants no access. Actual SDK calls still check their
current target permissions. Share each event place
with the executing account before activation. Personal Code uses its owner's
account, including its current source-app access; resource-owned and app-owned
Code use their dedicated Code account.
Activation refuses a place the account cannot read. Cloud checks again before
every run, including catch-up, retries and deliberate reruns. A withdrawn
share prevents the next run; Runs shows that the account can no longer read
the event place, with retry available after access is restored.

Checking records each exact place, event and version in the immutable manifest
shown in the version approval. The checked bundle and Core refuse an event
from any other place. Activation installs these subscriptions with the
approved version's execution mandate. Own-place entrypoints retain
`event:<event-type>@<version>`; foreign-place entrypoints use a checked `:place:<index>` suffix.
Read the event metadata for the exact place; the name stays within the Runner
entrypoint budget even when the place has a long identifier. Runs for one Code and place execute in order without overlapping,
even across different event types. Existing run, backlog and capability
budgets apply; `core.code.event_backlog` also bounds registrations per Code.
See [Code runs](/en/docs/platform/code-runs#understand-event-deliveries) for
pause, replay, deduplication and queue behavior.

For an incoming-mail pattern, ordered helper functions, catch-up and real-message
preview, see [Mail automations with Code](/en/docs/platform/mail-code-automations).

## Serve routes

Resource-, app-owned and personal Code can register routes. Register routes at
module scope with literal paths. Core hosts the active, approved version at
`/code/<code-id>/…`:

```ts
import { app } from "@sdk";

app.get("/hello/:name", c => c.json({
  hello: c.req.param("name"),
  visitor: c.user?.id,
}));
app.get("/health", { public: true, title: "Service status" }, c => c.text("Ready"));
app.post("/save", async c => {
  const allowedUserIds = ["u_example"];
  if (!c.user || !allowedUserIds.includes(c.user.id))
    return c.json({ error: "forbidden" }, 403);
  const input = await c.req.json();
  // Validate input and perform any authorized SDK calls here.
  return c.redirect("/hello/saved");
});
```

Route handlers and middleware receive `c.locale` (the resolved BCP 47 request
locale) and `c.timeZone` (the resolved IANA visitor zone). Core uses the same
request preferences and installation defaults as other Cloud pages. For example,
format with `new Intl.DateTimeFormat(c.locale, { timeZone: c.timeZone })`, and
use the named zone when interpreting local date inputs. These values are
presentation metadata on public and member routes, not authority. Core forwards
neither cookies nor incoming headers to Code. Older queued requests without
this metadata use `en` and `UTC`; existing saved bundles keep their behavior
until a new version uses these fields.

`get`, `post`, `put`, `delete` and `all` accept a handler and optional
`{ public: true | false, layout: "plain", scripts: true, title: "Page name" }`; `scripts` lets the
route's pages run their own JavaScript and needs the `page_scripts` policy row
([Code policy](/en/docs/platform/code-policy#pages-with-their-own-scripts)); `layout` is described in
[Where a page appears](#where-a-page-appears). Paths contain literal segments and named parameters
such as `:id`; declarations match in order. A literal segment may hold dots,
such as `/export.csv`, but is never `.` or `..`. `HEAD` uses the GET handler.
Handlers return a page (`` html`…` ``), `c.html(page, status?)`, `c.json(value, status?)`,
`c.text(text, status?)`, `c.file(body, { name, type? })` or
`c.redirect(path, status?)`. Redirects stay inside this Code's namespace;
`/next` resolves to `/code/<code-id>/next`. Code cannot return arbitrary headers
or cookies. Routes support `app.get(path, options, handler)` (and the same
order for `post`, `put`, `delete` and `all`) so the handler stays last.
`app.get(path, handler, options)` remains a compatibility overload.

Pages default to status 200. `` c.html(html`…`, 500) `` returns a recovery page
with an error status; it preserves HTML escaping and leaves the original page
unchanged. The status must be an integer in 200–299 or 400–599, excluding
204 and 205, which cannot carry an HTML body. A 3xx page without a Location
header cannot redirect; use `c.redirect` instead. Invalid values throw
`code_invalid_response`.

A returned status of 500 or higher counts as a failed run, including JSON and
text responses. A returned 4xx counts as a successful run: it is an expected
refusal. The route's existing page data-access checks still apply before Cloud
delivers the response. These requests are never automatically retried.
When the data owner is unavailable, Cloud's own 503 page may appear instead
of the Code's recovery page.

An optional `title` names a page in the Code page list and its owner's
navigation for member GET pages only (including `app.all` routes that serve
GET). POST, public and parameterised routes are never listed. A route's title
also names its runs. Give viewing routes page names and routes that change data
action names, such as `app.post(path, { title: "Record return" }, handler)`.
It must be constant plain text of 1–200 characters after trimming,
without markup, control, formatting or line-separator characters, just like a
schedule title. Choose the title in the Code's language. Without a title, the
root keeps the translated “Home page” label and other pages use their path.
The title is checked version metadata; it changes no route, permission or
approval requirement. The HTML `<title>` still names the opened page's header
and browser tab.

At runtime, an invalid route title reports `code_sdk_invalid_route_title`;
the static checker reports `code_static_title` before saving the version.

`c.file` accepts text, a `Uint8Array`, an `ArrayBuffer`, a
`ReadableStream<string | Uint8Array>`, or a synchronous/asynchronous iterable
of text and byte chunks. Yield rows as they become available and keep source
queries paginated. Cloud applies backpressure and does not collect the file.
The operator's `core.code.file_bytes` and `core.code.wall_clock_ms` bound the
download; a limit, source failure or cancellation fails the transfer visibly
in the browser. A file is always an attachment, including when its media type
is HTML. There is no page download API: use a link to an own route.

For DATEV CSV, import `datevCsv`, `DatevCsvHeader` and `DatevPosting` from `@sdk`.
`const csv = datevCsv(header)` returns `csv.header` (BOM, batch header and
column names) and `csv.row(posting)` (one CRLF-terminated row). Both use the
stdlib DATEV 700/13 EUR serializer. Supply validated accounting data; the row
formatter refuses invalid fixed-cent amounts, directions, dates outside the
period and accounts longer than the configured length plus one. Yield the
header, then one formatted row at a time through `c.file`.

`c.req` provides `path`, `method`, `raw`, `param(name)`, `query(name)`, `json()`,
`text()` and `formData()`. `c.req.path` is the Code-relative path decoded once
per segment, the same path used to select middleware. Static route segments
must match their declared spelling exactly. Named parameters accept encoded
data; `c.req.param(name)` returns that segment decoded once. Encoded separators
and dot segments are refused. `c.req.raw` retains a URL-encoded pathname.
Core forwards only the request data and normalized content type, never
incoming request headers, browser cookies or credentials.

Non-public routes open for every signed-in member of the Cloud, for personal,
resource and app Code alike. Guest accounts get 403 `code_members_only`
before the Code runs. A manual automation pause keeps routes reachable under
the same checks. A person who opens a refused, missing or policy-paused page in
the browser sees the Cloud's "not available" page instead of a code, the same
one in every case; scripts and the page's own requests keep the JSON codes.
These routes run with the Code account's authority; personal Code uses its
owner's mandate. Check `c.user` before reading private data or performing
effects. For an owner-only page, compare `c.user.id` to the
intended person's ID in shared middleware or in every protected handler.

Routes require a signed-in member's session by default; guests are refused.
Check `c.user` in the handler when access depends on the visitor:

```ts
type CodeUser = {
  id: string;
  username: string;
  groupIds: string[];
  groupNames: string[];
  kind: "user" | "guest";
  name: string;
};
```

`id` is the Cloud user ID, `username` is its login handle, `groupIds` and
`groupNames` are the effective groups' IDs and names respectively. `kind` is
the account profile, always `"user"` on a page that is not public, and `name`
is the display name.
Agents and other service accounts cannot visit private pages and are never
projected into `c.user`.

Public routes never see who is signed in. To recognise visitors, leave out
`public`; then a signed-in member may request the page. The handler may restrict
its audience, and the visitor still needs Read access to the named resources
queried by the page unless it declares `owner-data`.

The Code overview, Routes and Rights tabs state that member routes require
sign-in, exclude guests and Code may restrict access; GET routes without
`owner-data` also note that data requires Read access. Other routes do not
claim this data condition: withholding a response does not prevent an effect.

Public routes also require the `public_routes` policy classification and version-bound
administrator approval by default. Existing policy tables initially forbid this new
classification until an operator chooses its rule. Public routes require the literal `{ public: true }` in the checked
version and always receive `c.user === null`, including for signed-in visitors.
There is no platform audience or implicit access to underlying resources.
SDK calls retain the Code's execution principal and its existing grants;
the visitor's grants never become data authority.

Signed-in page requests share a limit of 20 requests per minute per visitor,
across Code pages. Public routes retain their per-IP and per-Code limits.

Non-public POST, PUT, PATCH and DELETE routes need a session-bound CSRF token.
Read `X-Code-CSRF` from a preceding GET response and send it as the same header,
retaining the session cookie. URL-encoded forms may submit it as `_csrf`; Core
removes that field before dispatch. A token from another session or another
Code is refused. Public routes never use a session, CSRF token or binding
cookie; public forms work without a token.

Requests share runner slots and Code concurrency limits. Their eight-second
budget includes queueing; busy admission returns 503 and a deadline returns
504. Mutations are never automatically retried. JSON, plain text and
URL-encoded bodies are supported, up to 8 KiB (4 KiB for public routes).
Non-file responses are at most 128 KiB. Streamed files retain the runner slot
until completion and use the operator's file-byte and wall-clock limits.
Public requests share a 20-per-minute limit per
client network and per Code. The Code page lists route entrypoints and their
last results; request runs appear in Runs with their timing and capability
calls. Visitor input and response payloads are transient.

Eligible event payloads come from event schemas; events with
`automation: false` are absent. `nav`, `webhook` and `fetch` are not app
methods; the typechecker rejects them.

## Middleware and request variables

`app.use(async (c, next) => …)` runs before all HTTP routes registered after
it. `app.use("/private", …)` applies to `/private` and its child paths, but not
`/privately`. Write the optional prefix as a string literal of path segments;
path variables and casts are rejected. Use `/` or omit it for all paths. Several middleware functions run in
registration order. Code after `await next()` runs in reverse order as the
handler returns. Return a context Response to stop, or call `next()` once.
Use `return next()` when no work follows it. Catch errors around `await next()`
to return your own failure response. Check access before calling `next()`:
work already started downstream is allowed to finish. Without a Response or
a call to `next()`, the request fails with `code_invalid_response`.

Declare request variables once with the generic on `use`, and capture its
returned app for the later registrations:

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
[Access checks](#check-access) shows how to keep public paths reachable.
SDK calls in middleware use the same Code account, approval and declared-set
checks as calls in handlers. Register `use` at module scope, as a statement
or as the initializer of a `const` binding. Schedules and events do not run
HTTP middleware.

## Check access

Every non-public route admits every signed-in member; guests are refused.
Check access in each protected handler before reading data or performing effects.
Shared checks may use `app.use()` before the routes they protect. Prefer handler
checks to exceptions based on path prefixes, especially when public and private
routes share a Code. SDK calls use the Code account's grants, including
shares given to resource Code's service account. The visitor's permissions
do not limit those calls. Public routes have `c.user === null`.

`code_check` warns, without blocking the version, about two cases:

- `code_route_unchecked`: a non-public route whose handler and matching
  `app.use()` before it never read `c.user`. Every member can open it, and it
  runs with the owner's rights.
- `code_route_before_middleware`: a non-public route registered before an
  `app.use()` whose prefix matches it. That middleware never runs for it.

Only a read of `c.user` in the handler itself, or in middleware registered
before it whose prefix covers the whole route, counts. A check in a helper or
callback function is not recognized, and middleware in another module counts
only while no module uses a top-level `await`.

When several private handlers share a rule, scope it with `app.use("/private", …)`
before their registrations. Declared middleware prefixes share the routing
contract; avoid hand-written `c.req.path` checks that exempt public paths.
Returning a Response stops before the handler; `return next()` continues.
This check also covers later POST, PUT, DELETE and ALL routes under the prefix:

```ts
import { app } from "@sdk";
const allowedUserIds = ["u_example"];
app.use("/private", async (c, next) => {
  if (!c.user || !allowedUserIds.includes(c.user.id))
    return c.json({ error: "forbidden" }, 403);
  return next();
});
app.get("/private/account", c => c.json({ allowed: true }));
app.get("/public/status", c => c.text("Ready"), { public: true });
export default app;
```

Without a prefix, middleware runs on **every** later HTTP route, including
public routes. Scope access rules with a private prefix instead of exempting
public paths. Public
routes still run through matching middleware with `c.user === null`, even
when the visitor is signed in. Registration order matters: earlier routes,
schedules and event handlers are unaffected. Middleware changes neither the
execution owner nor approval requirements; its own SDK calls are checked
and must belong to the version's declared capability set.

Use one explicit field per identifier. `id` is the immutable Cloud user ID;
`username` is the short login handle. `groupIds` and `groupNames` contain the
effective Cloud group IDs and names. IPA groups have Cloud UUIDs assigned on
sync and their IPA group names. Names may change and may coincide with IDs or
usernames. Prefer IDs when the rule must survive a rename. There is no mixed
user/group or ID/name lookup. Group names can repeat across identity providers; a name check admits all matching groups. Prefer `groupIds` for an unambiguous group authorization rule.

A fixed list of user IDs:

```ts
import { app } from "@sdk";
const allowedUserIds = ["u_example"];
app.get("/", c => {
  if (!c.user || !allowedUserIds.includes(c.user.id))
    return c.json({ error: "forbidden" }, 403);
  return c.json({ allowed: true });
});
export default app;
```

A fixed list of login handles, compared only to `username`:

```ts
import { app } from "@sdk";
const allowedUsernames = ["alex"];
app.get("/", c => {
  if (!c.user || !allowedUsernames.includes(c.user.username))
    return c.json({ error: "forbidden" }, 403);
  return c.json({ allowed: true });
});
export default app;
```

A group name, or independently a group ID. Each route below defines its own
rule; the routes do not combine user and group identifiers:

```ts
import { app } from "@sdk";
const allowedGroupNames = ["support"];
const allowedGroupIds = ["00000000-0000-4000-8000-0000000000aa"];
app.get("/by-group-name", c => {
  if (!c.user || !c.user.groupNames.some(name => allowedGroupNames.includes(name)))
    return c.json({ error: "forbidden" }, 403);
  return c.json({ allowed: true });
});
app.get("/by-group-id", c => {
  if (!c.user || !c.user.groupIds.some(id => allowedGroupIds.includes(id)))
    return c.json({ error: "forbidden" }, 403);
  return c.json({ allowed: true });
});
export default app;
```

A Grids allowlist can hold separate text columns for a user ID, username,
group ID and group name. Discover the real Base, Table and Field IDs through
Grids before writing the query. Give the Code account read access to this
Base; allow only trusted editors to change the allowlist. Each non-empty
cell below grants access through its matching identity field. Keep this
allowlist within one complete page (at most 100 rows); an incomplete or
failed result refuses access. The example IDs are fictional.

```ts
import { app, grids } from "@sdk";
const allowlist = grids.base("Base01");
app.get("/", async c => {
  const user = c.user;
  if (!user) return c.json({ error: "forbidden" }, 403);
  const { data: result, page } = await allowlist.gql.execute({
    query: "from table {Table01}\nselect {Field01} as uid, {Field02} as username, {Field03} as groupId, {Field04} as groupName\nlimit 100",
    pageSize: 100,
  });
  if (!result.ok || result.truncated || page?.hasMore)
    return c.json({ error: "forbidden" }, 403);
  const allowed = result.rows.some(row => {
    const { uid, username, groupId, groupName } = row.values;
    return (typeof uid === "string" && uid !== "" && uid === user.id)
      || (typeof username === "string" && username !== "" && username === user.username)
      || (typeof groupId === "string" && groupId !== "" && user.groupIds.includes(groupId))
      || (typeof groupName === "string" && groupName !== "" && user.groupNames.includes(groupName));
  });
  if (!allowed) return c.json({ error: "forbidden" }, 403);
  return c.json({ allowed: true });
});
export default app;
```

## Generate and host an SDK

Platform tools import `generateCodeSdk` from `@k2b/cloud/code`:

```ts
import { generateCodeSdk } from "@k2b/cloud/code";

const sdk = generateCodeSdk(manifests, {
  mode: "resource",
  owner: { kind: "resource", ref: { type: "work-shop.workshop", id: "workshop-owner" } },
});
```

Supply the current validated `CapabilityManifest[]`. Write `sdk.declarations`
as `sdk.d.ts`, `sdk.runtime` as `sdk.js`, and resolve `@sdk` to that pair in
the checker and bundler. Both generated files are standalone. JSON Schema
shapes become structural TypeScript; constraints such as string lengths
remain validated by the dispatcher. Local schema references are supported;
unresolved or external references fail generation.

`GeneratedCodeSdk` contains a version-1 `CodeSdkManifest` with:

- `apps`: module export names and originating manifest hashes;
- `handles`: target Types, factory property paths and app export names;
- `operations`: qualified IDs, method paths, targets, refs, input/data schemas,
  schema hashes and idempotency policy;
- `omitted`: excluded operation IDs, targets, mapped method paths and reasons,
  so the checker can explain unavailable camelCase calls;
- `events` and `appMethods`: eligible events and supported app registration methods;
- `mode` and optional `owner`: the execution mode and fixed owner.

The checker uses these paths with the user's source to resolve handle literals and
permissions. This generation manifest is not a checked version manifest or
an authorization grant.

The runtime exports an internal `__codeSdk` control object for the trusted
host. Import the SDK and bind it once **before evaluating the user module**
with `__codeSdk.bind(cloud)`, where `cloud` satisfies
`CodeSdkBridge`. Each method calls `cloud.call(capability, invocation)`.
`CodeSdkInvocation` separates the canonical `NormalizedCapabilityCall` in
`call` from transport metadata in `metadata`; hash only `call` with
`capabilityCallDigest`. The bridge resolves domain data and throws on refusal,
matching the runner's `cloud.call(operation, input)` seam. It attaches run
identity and credentials outside the sandbox. The checker must reserve
`__codeSdk` for the host and reject imports of it from user code; hiding it
from declarations alone does not enforce that rule.

`__codeSdk.entries()` returns schedule and route descriptors. Schedules carry `kind`, `cron`, optional `at` and `timeZone`, and
an `entrypoint` equal to the required schedule name, plus `title` when declared.
Reordering registrations preserves each schedule’s identity across versions.
Registration does not execute callbacks. The checker must import Code once
to collect its registrations. Core uses those descriptors to schedule work;
the trusted bundle wrapper invokes
`__codeSdk.run(entrypoint, context)` for the selected callback. The one-shot host binds
the bridge and executes its Code directly instead.

`CodeSdkOptions`, `CodeSdkOwner`, `CodeSdkOperation`, `CodeSdkHandle`,
`CodeSdkInvocation`, `CodeSdkCallMetadata`, and `CodeSdkBridge` are exported with doc comments for checker, test-kit,
CLI and chat consumers. The SDK imports no database, broker, storage or
credential clients.

The [Code checker](/en/docs/platform/code-checker) consumes this generation
manifest to produce the immutable `CodeVersionManifest`, source locations,
permission changes, and the runner's ESM bundle.

## Key-value

Data that people should see or edit belongs in Grids. State that only the Code
remembers for itself, such as sync positions, processed IDs, small caches and
counters, belongs in `kv`, or in `db` when it needs SQL.

```ts
import { app, kv } from "@sdk";

app.schedule({ cron: "0 8 * * *", name: "remember-run" }, async () => {
  const previous = await kv.get<string>("last-run");
  console.log({ previous });
  await kv.set("last-run", new Date().toISOString());
});
export default app;
```

| Method | Result |
| --- | --- |
| `kv.get<T>(key)` | The JSON value, or `undefined` for a missing key; `T` describes the expected value without validating it |
| `kv.set(key, value)` | Stores or replaces a JSON value; returns `Promise<void>` |
| `kv.delete(key)` | Removes a key, including when already absent; returns `Promise<void>` |
| `kv.list(prefix?, { limit?, after? })` | Keys in UTF-8 byte order with a literal, case-sensitive prefix; omitted prefix matches all keys |

Keys are nonempty strings of at most 512 UTF-16 code units, the same string
budget as a Cloud resource ID. A list prefix may be empty. Serialized JSON
values use at most 8,192 UTF-8 bytes, one quarter of Code's 32 KiB maximum
call input budget, leaving space for JSON escaping, SQL and the key. Cycles,
`undefined`, non-finite numbers and non-plain objects (Map, Set, Date and class
instances) are rejected, including when nested. Use JSON scalars, arrays and
objects whose prototype is `Object.prototype` or `null`. Lists default to at most 85
keys and accept integer limits from 1 to 85. This cap fits the database's
256 KiB result budget even with maximum-length, JSON-escaped keys. To continue,
pass the last returned key as `after` with the same prefix; stop when a page
has fewer keys than `limit` (85 by default). `after` has the same bounds as a
key. Ordering is SQLite's binary UTF-8 byte order, which can differ from
JavaScript's default string sort.
Bound the total pages or items per run, just as for application Queries.
Invalid keys, values and limits raise `CodeError` with `code_kv_key`,
`code_kv_value` and `code_kv_limit` respectively.

The first `kv.set` lazily creates the reserved table `code_kv` in this Code's existing
database. `code_kv` is reserved: don't create, alter or drop a table with this
name; read it only for debugging. Do not change its contents through SQL.
It shares `db`'s storage quota, version lifetime, pause behavior, deletion and
SQLite exports.
`get`, `list` and `delete` first check whether the table exists: they use one
database bridge call when absent and two when present. Missing values and
tables return `undefined` or an empty list; deleting an absent table does nothing.
Reads only issue queries, so a run that only reads `kv` keeps its ordinary
automatic retry eligibility. The first `set` per run uses two bridge calls,
then one for each later `set`. Lower administrator call-input limits
still apply. Reads are separate from writes: `get` followed by `set` is not
atomic. Use `db.batch` with your own table for atomic SQL changes. Temporary
`code_run` projects have neither `kv` nor `db`.

## Database

Every lasting Code, personal or resource-owned, has its own SQLite database.
Import `db` or `kv` from `@sdk`. Cloud creates the database on its first call; checking,
submitting and opening the Code page do not create it. Data survives new Code
versions. Deleting the Code, or deleting its owner, also deletes its database.
Code pages and `cld code show <code>` show storage used, the current limit and
the owner's reserved capacity. Editors and administrators can export a SQLite
snapshot from the page or with `cld code db export <code> --out <file>`.
Pausing a Code preserves its data, including data used by historical versions.
See [Code storage](/en/docs/operations/code-storage) for lifecycle and exports.

```ts
import { app, db } from "@sdk";

app.schedule({ cron: "0 8 * * *", name: "daily-count" }, async () => {
  await db.exec("CREATE TABLE IF NOT EXISTS counts (day TEXT PRIMARY KEY, total INTEGER NOT NULL)");
  await db.batch([
    { sql: "INSERT INTO counts(day, total) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET total = total + excluded.total", params: [new Date().toISOString().slice(0, 10), 1] },
  ]);
  const rows = await db.query<{ day: string; total: number }>(
    "SELECT day, total FROM counts ORDER BY day DESC LIMIT ?", [7],
  );
  console.log(rows);
});
export default app;
```

| Method | Result |
| --- | --- |
| `db.query<Row>(sql, params?)` | Rows directly as `Row[]`; the generic describes the expected rows and does not validate them |
| `db.exec(sql, params?)` | `{ changes: number }` for one write or schema statement |
| `db.batch([{ sql, params }])` | `{ changes: number }[]` in statement order; all statements commit together or roll back |

Use `?` placeholders and bound parameters for values. Parameters accept strings,
finite numbers, booleans and `null`; they cannot substitute table or column names.
Never concatenate outside input into SQL. `query` accepts read statements only.
Keep database schema changes compatible with any overlapping older runs.

Each call, including one batch, spends one run bridge call. The existing call
input budget bounds SQL and parameters; each statement has a maximum of 15 seconds,
within the remaining run deadline. Results are limited to 256 KiB, so select only
the columns and rows you need. RSQL also enforces statement and storage limits.
`core.code.database_bytes` sets the database quota. A write over the quota raises
`CodeError` with `code_db_full`; a result over the response budget raises
`code_db_limit`, and a statement timeout raises `code_db_timeout`. The owner-wide
`core.code.database_owner_bytes` limit reserves each database's full ceiling
before provisioning or quota increases. Its default is ten times the default
per-Code allowance (1,000 MiB). `code_db_owner_full` means the owner has no
remaining capacity: delete unused Code or ask an administrator to raise the
owner limit. Existing reads and SQLite exports remain available. A timeout or
lost connection can leave a write outcome unknown: check an application-owned
idempotency key before retrying. Concurrent namespace initialization or deletion
can return `code_db_busy` (503); retry shortly afterward.

An administrator must configure the RSQL URL, secret token and allowed targets
under **Administration → Code → Limits**. Without a working configuration, `db`
raises `code_db_unavailable` (503) with a message to contact an administrator.
Code that does not call `db` continues to run. DB use appears in the checked
manifest and submission evidence. It has no per-call capability approval.

One-off chat `code_run` cannot import `db`: it has no lasting Code to own a
database. The checker explains this with `code_db_temporary`. Studio databases
and their grants are removed during upgrade; no data transfers to Code. Export
Studio data before upgrading, as described in [Upgrade to Code](/en/docs/operations/upgrade-to-code).

## One-off chat runs

Gustav's one-off `code_run` compiler supplies the same `generateCodeSdk` output
with `mode: "code_run"` and executes it in the Code runner's isolated workerd
runtime. It binds normalized targets, refs and idempotency metadata to the
current person's Assistant turn, preserving capability access checks and
approvals. It does not create a lasting Code, version or version mandate.
The host admits only operations and target/ref Types from the authorized
catalog captured for that run. Calls outside it fail with
`code_capability_undeclared`; actual Actions still follow the turn's approval
flow. This also applies to raw `cloud.capabilities.run` calls.
SDK Queries return `{data, page?}`; read fields from `data` and follow the
returned cursor when `page.hasMore`. Streaming reads return `FileRef`, and
Actions return domain data directly. The older `cloud.capabilities.run` keeps
returning its capability envelope. This mode has no `app` or `owner`,
and accepts dynamic IDs. The host also exports its existing `cloud.sheet`
helpers as `sheet` from `@sdk`. Other package imports remain unavailable;
chat runs do not have the [stdlib entries](#standard-library).
`http` and `secrets` use the person's existing chat HTTP approvals and secret
bindings. Secret values remain in the Assistant host. Files, views, progress,
logs, return values and script errors keep their chat result format.

Pass a streaming read's `FileRef` to the `file` argument of a file-input write
Action in the same run. The host transfers the bytes and returns the completed
Action data. A destination may choose its own upload name. Files above the
destination's declared byte limit are refused before preparation or approval.
Each reference can be used for one write attempt. The usual Action review and
approval still apply. File bytes stay outside the script bridge.
One-off runs allow 50 MiB per file and 250 MiB of
stream transfers in total, counting both the read and the upload. After an
interrupted write, inspect its status before attempting another import.

One-off runs share runner capacity and use its fixed wall-clock, memory and
bridge budgets; see [One-off chat jobs](/en/docs/platform/code-runs#one-off-chat-jobs).
Scheduled chat routines are retired. Rebuild timed work as reviewed personal
Code with `app.schedule` and `core.ai.chat(chatId).send`.
Routine grants do not transfer. Studio RSQL `database` grants are unavailable in
runner `code_run`. Chat accepts inline `code` and optional `inputPaths` only;
saved script `id`, published `version`, and Studio `resourceId` contexts are
rejected. App KV/files storage is also unavailable; use chat or Project files.
Use an application's permission-aware capabilities for application data.
Lasting Code has its own lazy database; Studio data and grants never transfer.

See [Gustav Code tools](/en/docs/platform/gustav-code-tools) for a one-call CSV
example and the lasting-Code workflow.

The existing `cloud.capabilities.run(name, input, options?)` also accepts explicit
normalized `target`, `refs` and `idempotencyKey` in its optional third argument.
A key is allowed only for an Action declaring required idempotency; retain it
for retries of the same effect. Omitting it preserves the existing per-call
key. Scripts keep the same permissions and approvals.


## Mail triage: category first

Discover `core.ai.decide` in the live SDK before using it. It is a read-only query
and returns typed answers with probabilities, plus model and usage. The checker
marks this call as **AI** (**KI**); the Cloud-Admin policy controls release.
The caller's person or service account pays from its own AI allowance.

Ask category first. Ask urgency together with category or after it, never alone.
This one-off `code_run` example returns a review flag only for confidently
classified support messages. Urgent spam stays outside that category. Thresholds depend on the cost
of mistakes; probabilities are estimates. The example changes no records.

<!-- ai1-mail-triage -->
```ts
import { core } from "@sdk";

export default async function triage() {
  // Fictional mail; in real Code, read the mail through its authorized SDK first.
  const { data: result } = await core.ai.decide({
    task: "mail.triage",
    input: { subject: "Urgent: claim your prize", text: "Act now to receive a prize." },
    questions: {
      category: {
        type: "choice",
        instructions: "What kind of message is this?",
        criteria: { support: "Help with an existing order", spam: "Unsolicited advertising or deceptive messages" },
      },
      urgent: { type: "boolean", instructions: "Does this message need urgent attention within its category?" },
    },
  });
  const category = result.answers.category;
  if (category?.type !== "choice" || category.choice !== "support" || category.confidence < 0.9) return false;
  const urgent = result.answers.urgent;
  return urgent.confidence >= 0.9;
}
```

For lasting Code, save this function in a helper module and call it from a
schedule. Schedule callbacks return `void`; use the flag inside the callback
when deciding whether a separate authorized action is appropriate.

Optional `files: FileRef[]` and `model: { id }`, image support, quota
failures and byte limits follow
[Typed decision questions](/en/docs/ai/structured-and-background-ai#ask-typed-decision-questions).


`input` aliases the earlier `state` field; `state` takes precedence if both
are supplied. `type: "boolean"` aliases `"noul"`. Boolean answers retain
`type: "noul"`, `value` and `probability`, and add `confidence` with the same
value as `probability`. Existing names and their result types remain supported.
Calls using the new
`input` or `boolean` aliases infer each answer's type and named choices.
For a legacy `state`/`noul` request, import `Core_Ai_DecideInput`, declare the
request with `satisfies Core_Ai_DecideInput`, and opt into precise answers with
`core.ai.decide<typeof request>(request)`; otherwise keep the existing
discriminator checks.

## Generate text and extract fields

Discover `core.ai.generate` in the live SDK. It is a query classified
as **AI / KI**, using the caller's allowance and Code's execution budgets.
Use it for summaries, draft text or validated extraction. Put source data in
`input` and trusted instructions in `prompt`.

Only `generate` and `decide` reserve the synchronous Code AI attempt allowance.
Skill, catalog and chat history reads remain available when that allowance
is zero or reserved by another inference call, subject to ordinary permissions,
policy and capability call limits. [Chat turns](#write-to-your-gustav-chat)
use their own daily Code and interactive allowance checks.

<!-- gate-1a-generation -->
```ts
import { core } from "@sdk";

export default async function summarize() {
  // Fictional source; read real mail through its authorized SDK first.
  const input = { body: "Please deliver three chairs by Friday." };
  const { data: summary } = await core.ai.generate({
    task: "mail.summary",
    prompt: "Summarize the message in one sentence.",
    input,
    model: { class: "fast" },
    output: { type: "text", maxChars: 500 },
  });
  const { data: extracted } = await core.ai.generate({
    task: "mail.extract",
    prompt: "Extract the requested item and quantity from the message.",
    input,
    output: {
      type: "json",
      schema: {
        type: "object",
        properties: {
          item: { type: "string", maxLength: 100 },
          quantity: { type: "integer" },
        },
        required: ["item", "quantity"],
        additionalProperties: false,
      },
    },
  });
  return { summary: summary.output, extracted: extracted.output };
}
```

The generated SDK preserves the existing JSON result type for ordinary calls.
Narrow `output` before reading its fields. To opt into a precise result, declare
a request with `satisfies Core_Ai_GenerateInput` and call
`core.ai.generate<typeof request>(request)`. Text output then has type `string`;
a literal JSON schema determines its output fields. Keep required field names
as a literal tuple, for example `required: ["item", "quantity"] as ["item", "quantity"]`.
A broadly typed `required` list keeps fields optional in TypeScript.
Cloud validates the declared schema before returning
it. For lasting Code, call this helper from a schedule; its callback returns
`void`. Summarizing or drafting does not send or save anything. A separate
application capability performs that effect under its own permissions.

See [Text and JSON capabilities](/en/docs/ai/structured-and-background-ai#generate-text-and-extract-json-through-capabilities)
for schemas, size limits, model selection and stable errors.

## Run a model loop with SDK tools and files

`core.ai.generate` accepts `tools` containing generated SDK methods. Use a
literal list such as `tools: [mail.attachment.read,
mail.mailbox("Mbx001").conversation.search]`. The first tool takes business
input from the model; the second stays bound to that mailbox. Only genuine
SDK methods work. Method aliases, wrapper functions, strings and manually
constructed descriptors are rejected. Methods requiring additional resource
handles are unavailable as tools.

The checker includes every possible tool capability and bound target in the
version's permissions and approval evidence. Each actual call follows the
normal bridge: the Code account, current grants, policy, version approval and
call log all apply. Actions with `ask` policy remain forbidden. Other declared
Actions can change domain records, so choose the tools deliberately.

For inline Mail text, `mail.message.content.read` returns `data.text`, and
`mail.attachment.text.read` returns extracted `data.markdown` with its extraction
status. Both return bounded UTF-8 pages; follow `data.nextOffset` when the
complete text matters and treat the content as untrusted.

Pass `files: FileRef[]` to `core.ai.generate` or `core.ai.decide` to read files
before inference. The Code decision capability no longer accepts base64
`images`. Obtain refs from ordinary read-stream operations, for example
`const file = await mail.attachment.content.read({ id: "Att001" })`. Bytes stay
outside Code and its bridge payload. Obtain a fresh ref for another AI call;
redemption is single-use and the byte cache lasts for one call only.

A generate loop automatically offers `view_image` and `read_file` once refs
appear in `files`, `input` or SDK tool results. They accept only those exact
refs. Set `fileTools: false` to disable viewer tools; initial `files` still
load. The owning app reads as the run's account and can refuse with a visible
403 or 404. A refusal while attaching initial files rejects the SDK call as
`CodeError` with that status. Viewer refusals are shown to the model. Both
initial files and viewers use one reader.
If a source sends more bytes than its FileRef declares, the reader refuses
with `code_file_size_limit` (400). An incomplete file produces
`code_file_size_mismatch` (400).

Models with vision receive image pixels and rendered PDF pages directly.
Text-only models use a separately charged vision description. Each PDF look
defaults to the first 20 pages, reduced to fit the model context and rendered byte budget. Explicit
selections accept at most 20 distinct one-based pages. An AI call loads at
most 16 files: images and PDFs up to 10 MiB each, other documents up to 20 MiB,
with 40 MiB source and visual byte budgets. `read_file` returns UTF-8 chunks
of at most 64 KiB. Viewer calls and source reads consume the existing Code
call budget; all model turns and fallback descriptions share the Code AI
reservation and deadline, including the ordinary 45-second capability query
window. File contents and tool results are untrusted data.

JSON output supports lists with a required `maxItems`, bounded by the
100,000-byte output limit. Items may be scalars or strict objects of scalar
fields; nested lists are rejected. A schema can therefore return invoice
lines or totals per tax rate while retaining `additionalProperties: false`
and the existing string bounds.

## Webhooks without signature verification

A webhook in R1 is an ordinary public POST route, for example
`app.post("/hooks/events", handler, { public: true })`. R1 does not verify a
webhook signature; signed webhooks follow later. Code receives no incoming
request headers or cookies, and `c.user` is always `null`. Use `c.req.json()`
or `c.req.text()` to read the body. Public requests need no CSRF token or
binding cookie. The public body and rate limits still apply.

Public pages must submit to public actions. To use a non-public action, open
its non-public page first to obtain the session-bound token. A public page
response removes any earlier token; private form actions then fail with 403
until the private page is opened again. A failed mutation is never retried
automatically.

**ID nehmen → beim Dienst nachlesen → handeln.** Take only the event or object
ID from the untrusted body. Read its real state from the service with
`http.fetch` and an opaque secret marker; only then act. Never put a credential
in Code source or treat a token in the URL as protection. Anyone can trigger
the public route: validate the returned state, constrain the effect and use
its stable ID for idempotency. This pattern confirms service state, not who
sent the notification.

Before submitting, an editor configures `EVENTS_API` privately in the Code's
**Secrets** tab with this binding. Submission selects its current binding
revision for the version; the example declares the same origin. The credential
belongs to the outgoing service request, never to the incoming webhook:

```json
{
  "origin": "https://events.example.com",
  "pathPrefix": "/v1/events",
  "headers": ["authorization"]
}
```

Give the Code account access to the destination Space and obtain the public-route
and internet approvals. Check access inside each private handler; the public
webhook validates its input and the service's state below.

```ts
import { app, http, secrets, spaces } from "@sdk";

http.allow(["https://events.example.com"]);
const team = spaces.space("Spc001");

app.post("/hooks/events", async c => {
  // Only the ID comes from the untrusted notification.
  const notification: unknown = await c.req.json();
  if (!notification || typeof notification !== "object" || !("id" in notification)
      || typeof notification.id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(notification.id))
    return c.json({ error: "invalid_id" }, 400);
  const response = await http.fetch(`https://events.example.com/v1/events/${notification.id}`, {
    headers: { authorization: `Bearer ${secrets.EVENTS_API}` },
  });
  if (response.status !== 200) return c.json({ error: "service_unavailable" }, 502);
  let event: unknown;
  try {
    event = await response.json();
  } catch {
    return c.json({ error: "invalid_service_response" }, 502);
  }
  if (!event || typeof event !== "object" || !("id" in event) || event.id !== notification.id
      || !("status" in event) || event.status !== "ready"
      || !("title" in event) || typeof event.title !== "string")
    return c.json({ error: "event_not_ready" }, 409);
  // Only the service's confirmed state determines the effect.
  await team.task.create({ title: event.title, idempotencyKey: `service-event:${event.id}` });
  return c.json({ accepted: true });
}, { public: true });
export default app;
```
