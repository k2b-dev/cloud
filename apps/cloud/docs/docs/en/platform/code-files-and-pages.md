---
title: Code files and pages
navTitle: Code files and pages
section: Platform services
order: 683
description: Generate files, attach them to app resources, and return checked Code pages.
tags: [code, capabilities, sdk, handles]
updated: 2026-12-15
---

# Code files and pages

Continue from [Code SDK](/en/docs/platform/code-sdk).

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
| `core.file.text.fromPieces.v1({ name, mediaType, pieces })` | The same text file as `fromText`, written piece by piece. See [Write a large file in pieces](#write-a-large-file-in-pieces). |
| `core.file.sheet.rowsToCsv.v1({ name, rows, columns?, delimiter?, bom? })` | The same CSV as `sheet.toCsv`, written row by row. See [Write a large file in pieces](#write-a-large-file-in-pieces). |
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
The optional shorthands `files.fromText` and `files.fromPieces` are available only when no app owns the
`files` export in the checking person's SDK. Use the Core path in shared projects:
app access can differ between people, so the shorthands can disappear when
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
refused before generating a file. For more content, use
[Write a large file in pieces](#write-a-large-file-in-pieces).

A run can attempt at most 64 files of up to 50 MiB each within a combined
250 MiB output budget. In-progress and failed generation reserve budget too. If
a run starts again after a failure, files that its earlier attempt wrote in
pieces no longer count.
Calls outside a Code run share the same limits per principal for ten minutes. The generated-file
cache is encrypted, single-use and expires after ten minutes; its run-bound FileRef
expires earlier when the run-token deadline does. Cancellation stops new work
and propagates to PDF rendering. PDF generation needs the operator's existing
Gotenberg configuration. Finance generation neither submits payments nor
claims bank acceptance or XSD validation.

### Write a large file in pieces

A single call can only carry a small file. For a larger one, such as a CSV with
20,000 rows, give the rows one by one. Both calls take a generator, an async
generator or a list, in lasting Code and in `code_run`:

| Call | Pieces |
| --- | --- |
| `core.file.sheet.rowsToCsv.v1({ name, rows, columns?, delimiter?, bom? })` | One row of plain cells at a time. |
| `core.file.text.fromPieces.v1({ name, mediaType, pieces })` | Text, in pieces of any length. |

Each returns an ordinary FileRef once the file is complete. This one-off script
saves 20,000 rows in Files:

<!-- csv-rows-example -->
```ts
import { core, files } from "@sdk";

async function* stockRows() {
  for (let number = 1; number <= 20_000; number++) {
    yield { article: `A-${String(number).padStart(5, "0")}`, stock: number % 120, price: 4.5 };
  }
}

export default async () => {
  const file = await core.file.sheet.rowsToCsv.v1({ name: "stock.csv", rows: stockRows() });
  return files.entry("Root001").file.save.v1({
    path: "Reports/stock.csv", file,
    idempotencyKey: "save-stock:2030-01-02",
  });
};
```

Lasting Code uses the same call. `imports` is again a fictional receiving app:

<!-- csv-rows-schedule-example -->
```ts
import { app, core, imports } from "@sdk";

async function* stockRows() {
  for (let number = 1; number <= 20_000; number++) {
    yield { article: `A-${String(number).padStart(5, "0")}`, stock: number % 120, price: 4.5 };
  }
}

app.schedule({ cron: "0 8 * * 1", timeZone: "Europe/Berlin", name: "stock-file", title: "Stock file" }, async c => {
  const file = await core.file.sheet.rowsToCsv.v1({ name: "stock.csv", rows: stockRows() });
  await imports.import({ file, idempotencyKey: `stock-file:${c.scheduledAt ?? c.runId}` });
});
export default app;
```

Cloud never holds all rows in memory. The generator waits when Cloud is slower
at storing them. It can also read page after page from an app between two rows.

- **Header.** The header must be known before the first row is written. From a
  generator it comes from the first row, so name all columns in `columns` when
  later rows have more. A list is read once for its columns, as in
  `sheet.toCsv`. A row with an unknown column ends the call.
- **Format.** Separator, byte-order mark, decimals, quoting and the protection
  against formulas are those of `sheet.toCsv`. The same rows give the same file.
- **Limits.** A file holds at most 50 MiB, and a run creates at most 64 files
  with 250 MiB together. Cloud counts what is written. `CodeError` names the
  limit: `code_file_size_limit` for the file, `code_file_limit` for the run.
  A generator without an end stops there, or at the time limit of the run.
- **Memory.** What the script itself holds counts towards the 128 MiB that its
  process has by default, together with other runs in that process. Pass rows on
  as you read them instead of collecting them first. A script that holds very
  many rows, or two runs that each write a file near 50 MiB at the same moment,
  can still end with `memory_limit`.
- **Calls.** Pieces do not count as calls of the run and are not part of its
  input. The finished file counts as one call. The run shows its name and size,
  not its content.
- **Failure.** There is no FileRef until the file is complete. If the generator
  throws, or the run fails, is cancelled or reaches its time limit, Cloud
  removes the pieces. A run that starts again begins with a new file and the
  full limits.

A piece that is not text, or a cell that is not plain, raises
`code_file_pieces_invalid` with the number of the piece or row. PDF files and
office documents cannot be written in pieces.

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

### Send a file to a processing service

A signed-in member can send one nonempty `Blob`, `File` or single-file
`FormData` with `fetch("./jobs", { method: "POST", body: file })`. A private
POST route with `scripts: true` receives `c.req.upload` with its byte count.
Send other fields as query parameters. The text body is empty. Public
routes and ordinary form submissions cannot upload files this way.

The handle works once within this request. Pass it to `http.fetch` with POST
or PUT and no text body. A redirect fails. The file stays outside the runner
and its JSON budget. The smaller of 8 MiB and the configured file limit applies.
Queueing, upload and the service's acceptance all share the interactive deadline.
Use a short job request and poll separately. A slow connection can time out
even below the size limit.

This example expects an approved processor at `photos.example`. Give each
page its own service account. The processor must authenticate the page and
scope every operation to that account and the viewer supplied by the route.
It must validate image bytes, reject unsafe paths and duplicates, issue
unpredictable job IDs, cap decoded dimensions and remove expired jobs and
partial uploads. Agree on retention and cancellation before using real images.
Replace the example origin and configure the processor's authentication
before deployment.

<!-- code-photo-upload -->
```ts
import { app, html, http } from "@sdk";
http.allow(["https://photos.example"]);

app.get("/", () => html`<title>Photo export</title>
  <input type="file" id="image" accept="image/png,image/jpeg">
  <button id="start">Process</button>
  <output id="result"></output>
  <script>
    const result = document.querySelector("#result");
    document.querySelector("#start").onclick = async function () {
      const file = document.querySelector("#image").files[0];
      if (!file) return;
      this.disabled = true;
      result.textContent = "Uploading…";
      try {
        const response = await fetch("./jobs", {method:"POST", body:file});
        if (!response.ok) throw new Error();
        const job = await response.text();
        const link = document.createElement("a");
        link.href = "./result?id=" + encodeURIComponent(job);
        link.textContent = "Check result";
        result.replaceChildren(link);
      } catch {
        result.textContent = "Upload failed. Check your file and try again.";
      } finally {
        this.disabled = false;
      }
    };
  </script>`, { scripts: true });

app.post("/jobs", async c => {
  if (!c.user || !c.req.upload) return c.text("Choose a file", 400);
  const response = await http.fetch("https://photos.example/jobs", {
    method: "POST",
    headers: { "content-type": "application/octet-stream", "x-viewer": c.user.id },
    upload: c.req.upload,
  });
  const id = await response.text();
  if (response.status !== 202 || !/^[a-zA-Z0-9_-]+$/.test(id))
    return c.text("Upload rejected", 400);
  return c.text(id, 202);
}, { scripts: true });

app.get("/result", async c => {
  const id = c.req.query("id") ?? "";
  if (!c.user || !/^[a-zA-Z0-9_-]+$/.test(id)) return c.text("Invalid job", 400);
  const url = "https://photos.example/jobs/" + id;
  const headers = { "x-viewer": c.user.id };
  const status = await http.fetch(url, { headers });
  if (status.status === 202)
    return html`<p>Processing…</p><a href="./result?id=${id}">Check again</a>`;
  if (status.status !== 200) return c.text("Result unavailable", 404);
  const size = Number(await status.text());
  if (!Number.isSafeInteger(size) || size <= 0) return c.text("Invalid size", 400);
  async function* chunks() {
    for (let offset = 0; offset < size; offset += 65536) {
      const part = await http.fetch(url + "?offset=" + offset, { headers });
      if (part.status !== 200) throw new Error("Missing file part");
      const bytes = Uint8Array.from(atob(part.bodyBase64), ch => ch.charCodeAt(0));
      if (bytes.length !== Math.min(size - offset, 65536)) throw new Error("Invalid file part");
      yield bytes;
    }
  }
  return c.file(chunks(), { name: "result.png", type: "image/png" });
});
export default app;
```

The service returns the ID as text with HTTP 202. Status returns 202 while busy,
then 200 with the result size in bytes. Each offset request returns the next
64 KiB or the remaining bytes of that immutable result. Budget one bridge call
for status and one per part. The configured call, rate and file limits still
apply. Use a link for the download so the browser streams the file.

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

### HTML classes and Web Components

For new pages, use the same `k2-` classes and elements as standalone
`@k2b/ui` HTML pages. The original class names above continue to work.
A page with a `k2-` class gets the native control styles even without a
script grant. Use `k2-field`, `k2-input` and `k2-btn` for a script-free form.

With an approved `page_scripts` grant, Cloud loads the component bundle
when the HTML contains a `<k2-…>` tag or a call to `ui.toast`, `ui.dismiss`,
`ui.prompt` or `ui.confirm`. Add `<meta name="k2-ui">` for elements created
entirely in JavaScript. Cloud supplies the stylesheet, script and theme.
Only that exact hashed script URL is added to the frame policy above.

```html
<form method="post">
  <k2-select name="site" label="Warehouse" required>
    <option value="north">North</option>
    <option value="south">South</option>
  </k2-select>
  <k2-date-input name="day" label="Arrival"></k2-date-input>
  <k2-markdown-editor name="note" label="Notes"></k2-markdown-editor>
  <button class="k2-btn" data-variant="primary">Save</button>
</form>
```

Custom fields require JavaScript. The browser submits their text values
through the existing form bridge. Multiple selections repeat the field name.
`k2-file-drop` gives the page local File objects. The bridge sends text
fields only. A page dialog only collects a decision inside the page. Cloud
still handles its own confirmations outside the frame. The bundle adds no
network access or permissions.

### Try the delivery form

Use a fresh Code project, personal or owned by a test base. Copy the block
into `code.ts`, [check and submit it](/en/code/first-code), have an
administrator approve `page_scripts`, then activate the version. Open
**Lieferung erfassen**. The private form shows the submitted values without
writing records. Try an empty warehouse, reset the form, then submit it.
Use fictional data. A file goes separately to the private upload route.
The example uses only its byte count and offers a text receipt. It stores
no file and sends nothing to another service. The receipt is a preview
from the supplied count, unsuitable as proof of delivery.

<!-- code-delivery-kit -->
```ts
import { app, html } from "@sdk";

app.get("/lieferung", { title: "Lieferung erfassen", scripts: true }, () => html`
  <title>Lieferung erfassen</title>
  <main class="k2-page">
    <div class="row"><h1>Wareneingang</h1><k2-copy value="WE-1042">WE-1042</k2-copy>
      <k2-menu label="Aktionen"><button id="info">Über die Lieferung</button>
        <button id="reference">Referenz ergänzen</button></k2-menu></div>
    <k2-dialog title="Lieferung WE-1042"><p>Beispiel ohne Speicherung.</p></k2-dialog>
    <k2-tabs label="Wareneingang">
      <section title="Erfassung">
        <form id="delivery" action="./annahme" method="post">
          <div class="k2-grid" style="width:100%">
            <k2-combobox label="Lieferant" name="supplier"><option>Nordlicht</option></k2-combobox>
            <k2-select label="Lager (Pflichtfeld)" name="site" required>
              <option value="N">Nord</option><option value="S">Süd</option>
            </k2-select>
            <k2-select label="Artikel" name="items" multiple>
              <option selected>Tasse</option><option>Teller</option>
            </k2-select>
            <k2-money name="amount" label="Warenwert"></k2-money>
            <k2-date-input name="day" label="Liefertag"></k2-date-input>
            <k2-date-time-input name="start" label="Annahme"></k2-date-time-input>
          </div>
          <k2-markdown-editor name="note" label="Notiz"></k2-markdown-editor>
          <div class="row">
            <button type="submit" class="k2-btn" data-variant="primary">Lieferung erfassen</button>
            <button type="reset" class="k2-btn">Zurücksetzen</button>
            <output id="error" class="error" role="alert"></output>
          </div>
        </form>
      </section>
      <section title="Beleg">
        <k2-file-drop label="Lieferschein" single></k2-file-drop>
        <div class="row"><button id="upload" class="k2-btn">Beleg erstellen</button>
          <output id="result"></output></div>
      </section>
      <section title="Bestand">
        <k2-table searchable sortable><table>
          <thead><tr><th>Artikel</th><th data-type="number">Stück</th></tr></thead>
          <tbody><tr><td>Tasse</td><td>12</td></tr><tr><td>Teller</td><td>3</td></tr></tbody>
        </table></k2-table>
        <button class="k2-btn" id="compare">Vorwoche</button>
        <k2-chart data='[{"label":"Tasse","value":12},{"label":"Teller","value":3}]'></k2-chart>
        <k2-disclosure label="Wie wird gezählt?">Jeweils zum Wochenschluss.</k2-disclosure>
      </section>
    </k2-tabs>
  </main>
  <script>
    const find = selector => document.querySelector(selector);
    const form = find("#delivery");
    let notice;
    form.addEventListener("invalid", () => {
      find("#error").textContent = "Bitte ein Lager auswählen.";
      find("k2-select").focus();
    }, true);
    form.oninput = () => { find("#error").textContent = ""; };
    form.onreset = () => {
      find("#error").textContent = "";
      if (notice) ui.dismiss(notice);
    };
    find("#info").onclick = () => find("k2-dialog").showModal();
    find("#reference").onclick = async () => {
      const value = await ui.prompt("Referenz", {required:true});
      if (!value) return;
      find("k2-markdown-editor").value = value;
      notice = ui.toast("Referenz übernommen");
    };
    find("#compare").onclick = () => {
      find("k2-chart").data = [{label:"Tasse",value:7},{label:"Teller",value:4}];
      find("#compare").textContent = "Bestand der Vorwoche";
    };
    find("#upload").onclick = async function () {
      const result = find("#result");
      const file = find("k2-file-drop").files[0];
      if (!file) { result.textContent = "Bitte eine Datei wählen."; return; }
      this.disabled = true;
      try {
        if (!await ui.confirm("Beleg erstellen?")) return;
        result.textContent = "Datei wird übertragen …";
        const response = await fetch("./beleg", {method:"POST",body:file});
        if (!response.ok) throw new Error();
        const link = document.createElement("a");
        link.href = "./quittung?bytes=" + encodeURIComponent(await response.text());
        link.textContent = "Quittung herunterladen";
        result.replaceChildren(link);
      } catch {
        result.textContent = "Übertragung fehlgeschlagen. Versuche es erneut.";
      } finally {
        this.disabled = false;
      }
    };
  </script>
`);

app.post("/annahme", async c => {
  const values = await c.req.formData();
  if (!["N","S"].includes(String(values.get("site")))) return c.text("Lager fehlt", 400);
  return html`<main class="page"><h1>Lieferung geprüft</h1>
    <p>${values.getAll("items").join(", ")} · Lager ${String(values.get("site"))}</p>
    <p>${String(values.get("note") ?? "")}</p><a href="./lieferung">Weitere Lieferung</a></main>`;
});
app.post("/beleg", { scripts: true }, c =>
  c.req.upload ? c.text(String(c.req.upload.size)) : c.text("Datei fehlt", 400));
app.get("/quittung", c => {
  const bytes = c.req.query("bytes") ?? "";
  if (!/^[1-9][0-9]*$/.test(bytes) || Number(bytes) > 8 * 1024 * 1024) return c.text("Ungültige Größe", 400);
  return c.file("WE-1042 · " + bytes + " Bytes", { name: "WE-1042.txt", type: "text/plain" });
});
export default app;
```

To add a widget after parsing, use a loading hint on a scripted route.
For example, add this route above `export default app` and activate the
new version. Reload **Hinweis** after switching versions.

<!-- code-delivery-hint -->
```ts
app.get("/hinweis", { title: "Hinweis", scripts: true }, () => html`
  <meta name="k2-ui"><title>Hinweis</title>
  <script>
    const copy = document.createElement("k2-copy");
    copy.textContent = "WE-1042";
    document.body.append(copy);
  </script>
`);
```

### Where a page appears

Each route chooses its layout independently.

- **A members' route** (without `public`) appears inside the Cloud layout, like
  every Cloud page, in the app card every app has from 1024 px, without a
  sidebar. Signed-in members see it in their workspace, with the icon bar and
  their apps. Someone who opens it in a browser without a session goes to
  sign-in and comes back to it. When an owner app such as Grids embeds the
  same URL in an iframe, Core omits the surrounding workspace. The isolated
  document, approval checks, form and download handling, and feat/code
  badge stay in Core. A scripted workspace page scrolls inside its frame
  so a dialog or menu stays within the visible area above the badge.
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

The feat/code badge opens the page information. It sits at the bottom right
of the workspace or floats in the same corner on a plain page. In the
visitor frame it stays above the page so visitors see the warning before
the first field. Cloud draws the badge outside the page, so page code cannot
hide it, move it or change what it says.

The information card distinguishes what Cloud checks on each request from
what falls outside that review. When a page runs its own scripts, the badge says
so and the card explains that those scripts can send data outside Cloud.
The server decides which owner details to show each viewer. Everyone sees an app by its name and a mailbox or place only by its type; a
person's name only members of the Cloud see, while visitors without an account
and guests see that someone built the page. The visitor frame also warns
against entering passwords above the page. Press the label in any frame to
read the warning and see what Cloud checks, the automation and its running
version if you can see the Code, and what Cloud passes to the page about the
account (nothing on a public route). Members can use **Report page** to
contact the Cloud's administrators without notifying the owner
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
