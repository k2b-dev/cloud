---
title: Tools and approvals
navTitle: Tools and approvals
section: AI
order: 1040
description: Let models request application actions while keeping authorization and approval explicit.
tags: [ai, tools, approvals]
updated: 2026-12-30
---

# Tools and approvals

A tool gives the model a named action with validated input and output.

The model may request the action. Cloud still controls where it runs, whether
approval is required, and which actor reaches the implementation.

Capability results can include a [view](/en/docs/platform/capability-views)
of declarative blocks. Assistant shows the referenced canonical values directly;
the model reads `data` and a short description of the view and does not generate
a separate table payload. A view grants no authority; the CLI and MCP receive it
as text.

Applications can also restrict launched conversations through
[`allowedTools`](/en/docs/ai/chat-runtime-and-streaming). The stored ceiling applies
to later turns and forks as well as initial discovery. Action approval and domain
permissions still apply to every permitted operation.

Applications can declare [Action policies, per-call reviews, and receipts](/en/docs/platform/capabilities#describe-each-call-with-policy-and-typed-slots).
By default a silent policy offers to remember approval for a scope. An app
can opt a low-risk Action into automatic execution in a signed-in personal
turn. An asking policy still requires a decision for each call in a chat.
For an agent, a person can [decide otherwise](#who-decides-what-an-agent-does-alone).

## Define a server tool

```ts
import { defineAiTool } from "@k2b/cloud/ai";
import { z } from "zod";

export const archiveItem = defineAiTool({
  name: "archive_item",
  description: "Archive one inventory item.",
  inputSchema: z.object({
    itemId: z.string().uuid(),
  }),
  outputSchema: z.object({
    archived: z.boolean(),
  }),
  approval: "once",
  timeoutMs: 10_000,
  promptHint: "Use this when the user asks to archive an item.",
  toHistoricalResult: ({ output }) => output,
}).server(async ({ itemId }, { actor, signal }) => {
  await authorizeArchive(actor, itemId);
  await archive(itemId, { signal });
  return { archived: true };
});
```

The implementation receives the current request actor, abort signal, and
conversation ID.

Always authorize inside the tool. Approval confirms user intent. It does not
grant domain permission.

## Choose where it runs

| Builder | Execution |
| --- | --- |
| `.server(run)` | Cloud runs the implementation |
| `.client()` | A connected client handles the call |
| `.clientView()` | Cloud answers the call itself; the chat only shows it |
| `.clientInteraction()` | Browser handles an interactive action |

Register browser handlers with `createAiChatController({ frontendTools })`.
Submit the result through the controller. The runtime validates it against the
tool output schema before continuing.

Use a server tool for domain reads and writes. Use a frontend tool only when
the action requires browser state or direct user interaction.

### Run an optional tool in a local CLI

Local clients such as interactive `cld assistant` declare the tools they can
run through `clientToolIds`. Cloud declares their input and output schemas,
persists requests and results, and validates each result before continuing.
The client executes them, enforces workspace path rules, and asks the user
when a path or operation requires a decision. Cloud never reads the local
filesystem or executes a local command itself.

| Tool | Purpose |
| --- | --- |
| `local_list` | List local files and folders, optionally by glob, in pages; unreadable subfolders are skipped and named |
| `local_read` | Read local text with line numbers; upload documents and images for Cloud tools |
| `local_upload` | Upload local files into this chat and return chat paths |
| `local_download` | Save a chat file to a new or replaced local file |
| `local_write` | Create, append to, or replace a local text file |
| `local_move` | Move or rename local files and folders without overwriting |
| `load_local_skill` | Load a local Skill's instructions, directory and file list |
| `local_bash` | Run a command as the user's OS account in the workspace |

Local tool decisions are never remembered as Cloud approvals. The client
controls its questions; a completed call does not prove the user saw it.
Calls and results become chat history and are sent to the model. Retrieved
files and ordinary tool output remain untrusted data. Upload local files with
`local_upload` before using a chat path with `read_file`, `view_image`, or Code
Mode. The web app displays local tool history but does not offer or execute
these tools. See [cld assistant](/en/apps/cld/assistant) for local tools modes,
path rules and terminal questions.

Cloud approvals in cld use numbered **Approve once**, **Approve for this
chat**, and **Always approve** choices where allowed; Enter rejects. When only
one-time approval is available, the prompt uses `y/N`. Typed-ahead or pasted input never answers these questions.
Websites cannot be remembered from cld. `/approvals` and `cld assistant
approvals list|revoke` list and revoke remembered approvals, including websites
saved in the web; `list --chat <chat-id>` selects approvals limited to that chat.

## Set the approval policy

This policy belongs to tools declared with `defineAiTool()`. Dynamically loaded
app Capability Actions use the fixed AI Core policy described below.

| Policy | Behavior |
| --- | --- |
| `never` | Executes without an approval prompt |
| `once` | Requires approval for each call |
| `always` | Allows the user to remember approval |
| `{ kind: "user-configurable", default, scope }` | Uses a configurable default and optional shared scope |

The default is `once`.

Remembered approval is scoped to the actor, tool, and declared approval scope.
The browser offers remembering for the current chat where allowed. Earlier
**Always approve** choices still apply until the next major release. A
chat approval ends when the chat is deleted. Only use a shared scope when every
call covered by it has the same consequence.

A server tool that asks for something narrower than itself names it with
`context.requestApprovalFor(message, { toolName, approvalScope, always })`
instead of `context.requestApproval(message)`. The approval card then offers to
remember that target, never the tool. Code Mode uses this for the HTTP
requests and Capability Actions of a code run. The tool looks up remembered
approvals for its target itself, so AI Core does not. A tool that lets a
request through on a remembered website approval reports it with
`context.reportWebsiteReceipts([{ index, method, url }])` before the request
goes out. The chat records each receipt on the call, so it stays visible
whether the call succeeds, fails, or its turn stops; a receipt reported again
with the same `index` replaces itself.

Use `never` only for safe reads or deterministic presentation. Writes and
external side effects should require approval.

## Tool contracts

Use Zod schemas that contain only data required for the action.

Set `timeoutMs` for bounded work. Pass the abort signal to downstream calls.

Use `toHistoricalResult` when a full tool result is useful now but too large to
send to the model in later loops. Cloud still persists the full result for the
user.

Cloud sizes current-loop tool results from the selected model's context window,
up to the operator-configured ceiling. Large-context models can therefore use
substantial web extracts and file slices, while models without a known context
window use a conservative fallback. Tool-specific safety and transport limits
still apply, and historical projections stay compact for later loops.

`streamArgs` names top-level string arguments the chat shows while the model
is still writing the call, such as a file's `path` and `content`. The step
receives them a few times per second, each cut to its last 4 KB and starting
at a line, with the number of lines before that end (`liveArgs` on the tool
block). The complete arguments replace them when the call is written out. A
call that is cut off, malformed, or retried disappears again, so the chat only
keeps calls that exist. The tool never runs from these previews. Never list
arguments that can carry secrets.

`promptHint` adds one short usage nudge to the system prompt. Use it when the
model could finish with plain text but Cloud prefers the tool-backed experience,
as with surveys, the long-form text editor, charts, or presented files. Keep
operation details and arguments in the tool description and schema; the hint
does not replace either.

The built-in `card` tool shows one highlight figure the model already has as
one stat tile, the same look as a stats view. `tone` is accepted but not shown,
and the trend stays neutral because a card does not say whether up is better.
Its title, value, caption and trend wrap instead of being cut off; the tool
asks for a short value of about 20 characters and a one-line caption.
Optional `icon` is a Tabler icon name, such as `wallet`, drawn as the small
sign before the title. Every key figure has a sign: without `icon`, or with a
name that is no Tabler icon name, the figure shows the same neutral sign
(`hash`), never one guessed from its value.
Several figures computed in `code_run` belong in one `Stats` block of
`cloud.view` in that run, followed by `present({path})`. Consecutive cards stand together as one
flat row of key figures under one head, and a chart call whose charts are all
plain `stat` figures (title, value, subtitle, recent values, `icon`) stands as
the same row; a stat's `icon` is its sign as a card's is. Both are results of the chat: the box "In this chat" lists them and jumps
to them.

The built-in `chart` tool is a `clientView()` for a few values the model already
has that did not come from a code run. It shares the chart contract of
`cloud.chart()` in Chat code, without `width`, `height`, or format functions.
Set exactly one of `kind` or `charts` at the tool's flat root, with `title` and
optional `subtitle` (unit, period or source).

In chat code, `cloud.chart()` shows tooltips by default on
hover, keyboard focus and tap, using the same text as chat charts and their data
tables. Function formats also apply to tooltip values when `tooltip.format` is
absent.

Printed pages and PDFs (`cloud.pdf.render` and browser print) list the chart's values in a table below it, hidden on screen.
The table is complete with no extra row limit; PDF size grows with the number
of points.

| Kind | Data and options |
| --- | --- |
| `bar` | `data: [{label, value}]`; `xAxis: {label}` (category title), `yAxis`, `colorByBar`, `showValues`, `legend`, `references` |
| `line`, `scatter` | `series: [{label?, data: [{x, y}], role?}]`; `xAxis`, `yAxis`, `legend`, `references`. Line also accepts `legendValues` (opt-in cursor values), `area`, `smooth`, `points` (a hollow point on every value, off by default), series `style`, `step: "after" | "before" | "middle"`, `zero`, `forecast: {from, band?: [low, high][]}`, `threshold: {value, label}` and `marker: {at, label}`. Forecast bounds match the first series from `from`, sorted by X, including null gaps; every low must be at most its high. |
| `waterfall` | `start: {label, value}`, `steps: [{label, value}]`, `end: {label}`. Positive steps are inflows, negative steps outflows; the closing balance is calculated. `format`. |
| `area` | `layout: "stacked"`, ordered `x: (string | number)[]`, `series: [{label, data: (number | null)[]}]`; equal lengths, nonnegative values. `normalize: true` shows 100 %; tooltip retains share and amount. Nulls interrupt the stack; a zero total is a gap only in normalized mode. `legend`, `format`. |
| `pie`, `donut` | `data: [{label, value}]`; `legend`, `showLabels`, `format` |
| `histogram` | `data: number[]`; `bins` (count or ascending edges), `references` |
| `gauge` | `value`; `min`, `max`, `label`, `unit`, `format`, `thresholds` |
| `sparkline` | `data: number[]`; `area` |
| `boxplot` | `data: [{label, values: number[]}]`; `yAxis`, `references` |
| `heatmap` | `data: [{x, y, value}]`, with text categories and each x/y pair once; at most 17 rows (y categories), and column labels that fit a phone-wide chart; `min`, `max`, `showValues`, `format` |
| `barGauge` | 1..8 `data` items `{label, value, min?, max?}`; labels at most 10 characters. Optional shared `min`, `max`, `unit`, `format`, `thresholds`. |
| `stat` | `value`; `format`, `unit`, `delta` (change in the value's units), `better: "up" | "down"`, `sparkline: number[]` |

Axes accept `label`, `domain: [min, max]`, `ticks` (2..12), `scale: "linear" |
"log"` and `format`. Number formats are `{style?: "number" | "percent" |
"currency", currency?, unit?, decimals?, compact?}`. Currency requires an
uppercase three-letter code exactly when style is currency; percent takes
fractions, decimals is 0..10, and unit is a suffix of at most 12 characters.
Charts append it as written, also `B`; only `Stats` and `Detail` blocks of a
view read `unit: "B"` as a size.
A currency without decimals shows cents only when a value of the chart has
them.
Date x axes take `{date: "day" | "minute" | "second"}`. Bar charts label every
category and print each value with the y axis format when it stays readable;
`showValues: false` turns the values off, `true` keeps them even where they
need rows. Few short labels stand below columns. Many or long labels make one
row per category, with long labels wrapped onto two lines; a single chat chart
grows with its rows up to 40rem and scrolls them inside beyond it. Pie and donut slices show shares, so their
format applies to the values in tooltips and the data table.

Every chart kind accepts `tooltip: {label?, format?}`; groups do not. `label`
names the numeric value or y column in the data table and tooltips, ahead of
an axis label. `format` takes the number format above, without date
formats, and overrides value cells and tooltips. Counts, shares, x values and
axis ticks keep their own formats. For example,
`tooltip: {label: "Umsatz", format: {style: "currency", currency: "EUR"}}`
shows `1.200,00 €` for 1200 in German. A kind's `unit` remains appended.

`references` holds at most 8 `{value, axis?, label?}` lines, defaulting to y.
Only line, scatter and histogram accept x references. Reference values match
the axis type; automatic domains include them, and explicit domains must contain
them. Gauge and barGauge `thresholds` hold 1..8 `{value, label?}` bounds in
strictly ascending order within every effective min..max range (defaults 0..100).
Cloud uses palette colors for bands. Line series `style` is `solid`, `dashed` or
`dotted`; `role: "reference"` defaults a line to dashed unless style is set,
and makes scatter points hollow in chat. For stat, `better` lets the host choose
the change color; absent `better` or a zero change is neutral.

A group takes `charts` (2..6 complete chart specs), optional `linkX` and
`layout: "stack" | "grid"` (default stack). `linkX` requires line charts whose
x values are all numbers or all dates. There is no second y axis; use a group
for related measures with different units. Groups are separate charts, not
grouped or stacked bars; neither bar mode is supported
([upstream issue](https://github.com/k2b-dev/stdlib/issues/5)). See
[Chat interface](/en/docs/ai/chat-interface) for layout and cursor behavior.

Limits are 8 series and 480 values per series or ordinary data list. Boxplots
allow up to 480 groups; their observations count toward the 3,840-mark budget.
Heatmaps allow up to 3,840 cells. Each chart and each group has a total budget of
3,840 input marks, including boxplot observations and a stat's headline plus
sparkline. A line or sparkline needs at least two points; scatter needs one.
x values are finite numbers or `YYYY-MM-DD[THH:mm[:ss]]`, wall-clock time without
an offset. All series in a chart use the same x type.

The schema checks bounds before computing or drawing. It rejects nonexistent
dates, values at or below zero on a log axis, values outside an explicit domain,
values too close for their size to label an axis, zero-total pies and legends
that leave too little room for a pie. Heatmap column labels must fit a phone-wide
chart; validation names the allowed length or asks for fewer columns. The model
gets the reason. `parseCloudAiChartInput()` reads one chart without drawing;
`parseCloudAiChartToolView()` reads either a chart or a group.

Cloud answers chart calls without a browser, also in background and scheduled
runs. The transcript shows them later. Readers can switch each chart to its
data table and use Copy data. Filters, steps and comparison over computed rows
use `cloud.view.explorer` in `code_run`. Anything else the person interacts
with, such as a calculator, converter, timer or form, belongs in a Code page.

The built-in `show` tool draws a view the model writes inline: the blocks of
[Capability views](/en/docs/platform/capability-views), without data bindings.
Cloud checks them with the shared validator in the `result` place and stores
`{displayed: true, view, data: {}}`; the person sees the blocks under Gustav's
head, the model reads `displayed` and a short summary. A rejected view returns
what to change, such as a column that names a `key` instead of a `path`.
Gustav's views have these rules beyond the place:

- links go to `https:` addresses or Cloud resource links (`/open/<type>/~<id>`);
- no `Image`, `Form`, `Button` or `Draft`, and at most one `Choice`;
- a `Choice` has no `then`: the person's answer comes back to the model as
  their message ("Chosen in Gustav · …"), through the same choice route as an
  app's ([Choices](/en/docs/platform/capability-views#choices));
- line charts are straight with a point on every value unless the block says
  otherwise;
- no HTML. Anything to interact with beyond a choice belongs in a Code page.

Computed results stay in `code_run`: the script calls `cloud.view(blocks)`
with the same blocks, `cloud.view.chart(spec)` for one `Chart` block (which
also turns rows into a chart), or `cloud.view.explorer`, then the model calls
`present({path})` for each view the person should see. It never retypes run
values into chart arguments, app data or Markdown. A missing view requires
another run with `cloud.view`.

Views are JSON chat files under `/views/*.view.json`, checked on every server
write and again on `present`. A block view file is `{version: 1, blocks}`,
checked like `show`; `present` puts the checked view into its result, so the
chat draws it from the first frame with the same `BlockTree` as an app's
result, and terminals print it as text. A `Date` in a block becomes the run's
wall-clock time, or its calendar day at midnight. Block limits apply: 256
blocks, 200 table rows, 20 columns, 6 key figures, 100 detail rows, and 8
series of 480 values per chart; a view with its result stays within 256 KiB.
Model write tools reject `/views` paths. Users retain file editing, download,
rename and deletion rights; a file that no longer passes the check shows as an
ordinary file.

Views saved before blocks (`{view: "chart" | "group" | "table" | "stats" |
"details", ...}`) still show as they were saved. Only explorers are still
written in that format.

Explorers store one dataset as `{view: "explorer", title, subtitle?, columns,
rows, views, controls?}`. Columns are unique and typed (`text`, `number`, `date`,
`datetime` or `ref`); number columns take the chart number formats, and a `ref`
column holds Cloud references `{type, id, title?}` or null, shown by title and
opened through the owning app with the reader's access. Reference columns are allowed in
the table but cannot be encoded as x, y, series, value, filter or step.
`views` holds 1..6 strict chart mappings, each with a unique `id` (1..40
characters) and switcher `label` (1..80): bar (`x`, numeric `y`), line/scatter
(numeric or date/datetime `x`, numeric `y` or 1..8 unique y columns, optional
`series` with a single y), or heatmap (`x`, `y`, numeric `value`). All references
name existing column ids. `controls` is `{filter?, step?, compare?}`: filter and
series columns have at most 8 distinct values, step at most 480; all need
non-null cells in every row. Comparison needs a step and only line/scatter views.
Titles use 1..160 characters and subtitles 1..300; explorers allow at most 3,840 rows,
100 columns and 3,840 marks per view (rows × y columns), within the file limit.
Each view draws at most 480 bars per step (in total without a step) and 480
points per series per step.

Bars need one row per displayed x label per step, heatmaps one per displayed
x/y pair per step. Scripts aggregate to that grain before saving. Labels use
the table's localized cell text. Numeric axes and heatmap color bounds cover
the entire dataset, so filters and steps never rescale them; date x axes follow
the shown points. Validation checks axis precision without drawing, including
each date-axis step, and heatmap label fit over the union of steps. Strict
objects reject extra view, mapping or control keys.

Explorer filtering, stepping, pinned comparison, shared row selection and table
sorting happen locally and reset on reload. Hidden series retain their colors;
comparison lines are dashed and scatter points hollow. The table and **Copy
data** use the current state's rows, including the pinned step. The last
first-seen step opens initially, with every filter value visible. No saved
executable code or additional browser requests are needed for these interactions.

For an explorer, and a view saved before blocks, `present` returns a summary
without values and renders the assistant-owned view inline. A group summary lists each chart's kind and title to reserve its frame
while loading. Stats summaries include each label and booleans for sparkline,
sub and delta, so the host reserves the exact tile height without values.
Details summaries carry the field count and, for the first twelve fields, each
label, whether the value is a reference, and the length of its English display
text. The host sizes the record from a hidden copy of these fields with stand-in
text, so values that wrap on a phone keep their room; it shows at most twelve
one-line rows before the record scrolls. Explorer summaries list view ids,
labels and kinds, plus the `step`, `filter` and `compare` flags: step reserves
a slider row, filter or compare a controls row. Every reader validates the current
file; a file whose headings, stats parts or details sizes no longer match its
summary, including changed explorer mappings or control flags, and invalid or
missing files, show unavailable. Only assistant files below `/views/` ending in
`.view.json` qualify. HTML apps cannot save views; they draw with `cloud.chart()`.

The pure readers in `@k2b/cloud/ai/browser` are `parseCloudAiView`,
`checkCloudAiView`, `cloudAiViewSummary`, `cloudAiViewTable`, `cloudAiStatsTiles`,
`cloudAiDetailsRows`, `cloudAiTableTsv`,
`isAiViewFile`, `isAiViewPath`, `parseCloudAiChartToolView`,
`cloudAiExplorerControls` and `cloudAiExplorerState`. Parsing checks
schema and data without drawing; checking also verifies chart drawing for
writes; explorers check data and stepping without drawing on both write and read.
`cloudAiExplorerControls` returns localized filter and step choices in dataset
order and the initial request. `cloudAiExplorerState` projects chart inputs,
mark-to-dataset-row indexes and visible legends for a requested step, filter
keys and reference step. Table formatting uses the reader's locale; TSV quotes cells and guards
text against spreadsheet formulas. Table row keys are original row indices even
after sorting; hosts obtain a ref from `view.rows[Number(row.key)][column.id]`.
`cloudAiStatsTiles` returns formatted values and signed delta text, direction
and better/worse/neutral tone. `cloudAiDetailsRows` returns formatted text and
optional refs, with empty text for null. The view types, including
`CloudAiGroupView`, `CloudAiExplorerView`, `CloudAiExplorerRequest`, `CloudAiStatsView`, `CloudAiDetailsView` and `CloudAiViewReference`,
and these helpers are also exported from `@k2b/cloud/ai`, alongside
`createAiConversationView` and `AiViewInvalidError`. The writer checks conversation
ownership and archival, uses a title slug and deterministic run/index hash, and
preserves artifact retry and conflict semantics. Validation reports the issue;
field errors include paths; chart errors identify `charts[i]` in groups and
`views[i]` in explorers.
`CLOUD_AI_VIEW_DIRECTORY`, `CLOUD_AI_VIEW_SUFFIX`, `CLOUD_AI_VIEW_MAX_BYTES`,
`CLOUD_AI_TABLE_MAX_ROWS`, `CLOUD_AI_TABLE_MAX_COLUMNS`, `CLOUD_AI_VIEW_MAX_MARKS`,
`CLOUD_AI_GROUP_MAX_CHARTS` and `CLOUD_AI_STATS_MAX_ITEMS` export the bounds.

The built-in `text_editor` is a `clientInteraction()` for one complete
plain-text or Markdown draft of at most 20,000 characters. It is appropriate
when the user should revise substantial text before the model continues. The
browser keeps unsubmitted edits only in local component state, so reloading may
restore the original tool input. The user can accept the edited source or send
feedback without accepting it; after feedback, the model should revise the
original and present the complete replacement with `text_editor` again. A
submitted result is durable, but it only returns reviewed text or revision
feedback; writing a Mail draft, changing a Note, or sending a message remains a
separate authorized Capability Action with its own approval.

`view_image` is a safe read over one authorized conversation
file. Its input is an absolute file path and optional bounded guidance.
Cloud validates the image type and
size, invokes the selected model when it supports Vision or the
administrator-selected Vision tool model otherwise, and returns a bounded
description. Image contents remain untrusted data. Without either usable Vision
path, the tool reports that image inspection is unavailable.

`fetch_file` is an always-loaded safe read that imports one exact public HTTPS
file into the private conversation. It sends no cookies, credentials, or
authorization headers. Cloud resolves and pins a public network address,
repeats that check for every bounded redirect, and enforces both declared and
streamed byte limits. The result is an assistant-owned conversation file below
`/imports`; inspect it with `read_file` or `view_image`, then use `present` when
the user should receive the original file. For an HTML page, Cloud also stores
readable Markdown of the main content next to the raw file: title, headings,
paragraphs, lists, tables, and absolute links, without scripts, styles, or
navigation. The result returns this copy as `readable.path` and tells the model
to read it first. The raw HTML stays unchanged. The copy uses the same bounds
as other documents converted to Markdown: Cloud reads at most the first 20 MiB
of the page and keeps the copy within 1 MiB, ending a longer copy with a
truncation note. A page that needs more parser state than the conversion budget
is converted up to that point and ends with the truncation note. If the copy cannot be stored
(for example, because of the conversation quota), or the page has no readable
text, the result contains only the raw file. Both copies are untrusted data.
The tool does not clone or browse a repository, authenticate to a website, or
reach private network targets.
Download failures appear as a short category such as **File not found**,
**Authorization required**, or **File server error**, followed by an actionable
explanation; the activity disclosure retains the requested URL and full tool
response for diagnosis.

Clients that collect surveys or drafts can validate their results with
`CloudAiSurveyOutputSchema` and `CloudAiTextEditorOutputSchema` from
`@k2b/cloud/ai/browser` before submitting them.

## Discover and load tools

A personal chat uses the live capability catalog through its default tool
source:

```ts
toolSource: { kind: "default", appTools: true }
```

Tool-capable personal chats keep three bounded discovery tools available:

- `search_tools` searches Cloud built-ins and live app operations by task.
  Pass a string or up to ten searches, each with 1 to 200 characters. For
  example, `{ "query": ["conversation", "draft"], "appId": "mail" }` combines
  results in rank order, taking one hit per search at a time. The response
  contains at most 20 distinct tools. App operations use their stable qualified
  capability ID, such as `mail.conversation.list`. For each search the
  optional `appId` searches that app first. If it has no matches, discovery
  returns matching tools from other available apps or built-ins, within the
  same permissions and chat scope. Successful scoped searches
  stay scoped. Search includes operation titles in the request language as
  well as base titles and descriptions. `kind` is returned as metadata and is
  not a search filter. Searching never loads a tool;
- `load_tools` retains qualified capability IDs or stable built-in names.
  Skills and the system prompt may name either directly, so the model does not
  need a search call merely to translate an already known tool. It also accepts
  the provider name of an app operation, such as
  `mail__query__conversation_dot_list`, which a model may have seen in an
  earlier call. Its result lists `loaded` and `alreadyLoaded` tools as
  `{name, call}`, where `call` is the name the model calls the tool by, and
  every other requested name under `unavailable` with one reason:

  | Reason | Meaning |
  | --- | --- |
  | `unknown` | No tool has this exact name, or it names an optional built-in that is off, such as `memory` while memory is disabled |
  | `skill` | The name is an Assistant Skill this turn can load; `load_skill` loads it, not `load_tools` |
  | `not_offered_in_turn` | The tool exists, but this turn's client or task does not provide it, or the turn offers no app operations |
  | `not_allowed` | The conversation's fixed tool scope excludes it |
  | `app_offline` | The operation was loaded earlier, or the registry cannot be read, and its app is not in the live registry now |

  The model looks up an unknown name once with `search_tools`, loads a skill
  with `load_skill`, and does not search for or retry the other three in the
  same turn;
- `list_apps` returns a bounded map of exact app IDs to their live descriptions
  when the owning app is unclear.

Scheduled chat routines are retired. See
[Routines became Code](/en/docs/operations/routines-to-code) for the export and
reviewed rebuild path.

A loaded built-in or app operation becomes an ordinary named tool on the next model turn.
Cloud gives the model the operation's structure, required fields,
descriptions, enums, and useful formats. The provider remains responsible for
authoritative input validation and the complete result contract. A call to a
loaded app operation by its capability ID runs under its provider name. A call
to any other name the turn does not offer fails, and the model reads how to
find a callable name. If an operation disappears from the live catalog, AI Core
names it in the current request's availability notice and does not infer a
replacement. The app directory and unavailable names update on each model
request without changing the three discovery schemas. The conversation keeps
loaded names across a summary. Each resolution intersects them with current
permissions, the live catalog and the tools offered for this turn.

Capability providers may add the fixed result envelope's optional `summary`
when one short statement communicates the successful outcome better than raw
data. AI Core stores and displays that provider-authored text together with
semantic refs and links. It does not ask the model to supply a second
explanation of its own call.

Assistant keeps ordinary technical tool details collapsed by default. Result-
first experiences such as web sources, presented files, image
inspection, surveys, and the text editor remain directly visible or expanded.

Discovery is not authorization. Every invocation resolves the conversation's
current user, creates a short-lived request delegation, and lets the owning app
authenticate and authorize the operation again. Cloud never persists or
replays the user's browser cookie, bearer token, resource API key, or service
account credential for this path. An unavailable app or denied resource fails
that tool call without granting fallback access.

Loaded-tool state and remembered approvals store qualified capability IDs and
stable built-in names, never credentials or private contracts. Cloud generates
a provider-safe callable name when preparing a model request. Model message
history stores each call under its provider-safe name, and the `call` field of
a `load_tools` result carries that name. Code that reads stored tool calls
accepts both the capability ID and the provider name.
Cloud also describes each loaded capability's input in the schema subset every
model provider accepts: a tuple reaches the model as a bounded array of its
item schemas, an exclusive union (`oneOf`) as a plain union (`anyOf`), and the
app still validates the exact input.
When a result contains a semantic `open` or `edit` link, clients use
that exact path instead of inferring a route from a resource ref.

Never retry `ACTION_OUTCOME_UNKNOWN`. `INVALID_APP_RESPONSE` and `INTERNAL`
indicate a provider defect. Do not retry the same capability with unchanged
arguments; report the failure so the app can be fixed. Input validation and
schema mismatch errors may be corrected or refreshed according to their
structured error code.

The full provider declaration, schema, result, compatibility, and transport
contract lives in [App capabilities](/en/docs/platform/capabilities).

### Approve Capability Actions

In a chat, AI Core treats capability operation kinds as the approval boundary:

| Capability kind | AI Core behavior |
| --- | --- |
| Query | Execute without interactive approval |
| Silent Action with `chat: "automatic"` | Run after a successful scoped review in a chat turn started by the signed-in person, unless the review asks for confirmation |
| Action without `approval` | Require fresh approval for that call; it cannot be granted to a routine |
| Action with `approval: "rememberable"` | Offer one-time approval or **Yes, and don't ask again in this chat** for the app-owned review scope |

In the chat of a team agent, every Action asks with its card, also one with
`approval: "none"` and one that a submitted form calls. It does not run automatically,
a remembered approval does not count, and the card does not offer
**Yes, and don't ask again in this chat**.

For automatic execution, Core saves the live review before each call. A
pending or answered approval stays bound to its original decision process
on resume. A missing scope or an explicit `ask` requires confirmation.
Code, wakeups, delegated or restricted requests, and CLI turns gain no
automatic approval from this setting. A message that joins a running turn from
a client without a signed-in session ends automatic execution for that turn.

Capability manifests describe objective Action properties such as `openWorld`,
`destructive`, idempotency, and the optional availability of a review. AI Core
uses the canonical app-owned scope returned by a rememberable Action's live
review for the concrete arguments. A remembered choice matches the current
actor, qualified Action, and exact scope, and a chat choice also the chat. AI
Core never infers a broader scope from an attachment, resource ID, or
presentation metadata. A review that returns no `approvalScope` for particular
arguments makes that call ask every time in the chat, for example a copy into
another storage base.

The browser no longer offers **Always approve**. Choices made earlier still
apply until the next major release. A remembered choice never bypasses current
resource permissions or the Action's validation.

This approval confirms the user's intent for one model-requested call. It is
not application authorization. After approval, the owning app validates the
same arguments and checks current resource access and domain invariants before
performing the Action.

Each question is one platform [approval request](/en/docs/identity/approvals)
with the arguments and the review the person saw. Directly before the Action
runs, AI Core reviews the call again and uses the approval once. When the
review changed in the meantime, the turn asks again with the current review
instead of running the Action. When a restart interrupted the Action after its
approval was used, the call ends with an error instead of running again.

### Who decides what an agent does alone

For each Action and Query of an app, an agent does it alone (`auto`), asks first
(`ask`), or never does it (`never`). These rules decide, in this order:

1. The app can keep an Action for people with `unattended: false`. Then the
   answer is `never`, and nobody can change it.
2. A person who manages the agent can set the answer. The setting `auto` counts
   only for the meaning that the Action had at that time. When the app raises its
   `revision`, the setting no longer counts. `ask` and `never` stay.
3. Without a setting, the app suggests the answer. A Query and an Action with a
   silent policy run alone, unless the review asks for this call. Every other
   Action asks.
4. A call that changes who has access is never `auto`. The same holds when the
   Action has a review and the app gave none for this call, or one that Cloud
   cannot read.

A person can therefore allow an agent to send mail or to delete something
without a question. The answer always comes with its reason. It gives no access:
the app still checks what the account of the agent may do.

[What an agent may do alone](/en/docs/platform/capabilities#what-an-agent-may-do-alone)
shows what an app declares for this.

### Show an optional Action review

An Action may publish the fixed optional
[capability review](/en/docs/platform/capabilities#describe-an-action-before-it-runs).
After the model requests such an Action, AI Core resolves the review with the
current user and the same arguments before presenting the approval.

The question shows one sentence with typed chips from the review, Cloud's
reason line, the thing being changed, and two answers naming the deed and its
target. Cloud derives the reason from the review's `ask` or declared policy;
the model's `approvalReason` is no longer shown. Legacy reviews and Actions
without a policy use `app_asks`. Legacy question text and every detail remain
readable without treating the text as a new template.

| Reason code | Why Cloud asks |
| --- | --- |
| `sends` | This leaves Cloud |
| `deletes` | This cannot be brought back |
| `cannot_undo` | This cannot be set back |
| `involves_people` | This involves or notifies other people |
| `changes_access` | Who can see this changes |
| `keeps_working` | This keeps acting without the person |
| `sensitive` | This concerns payments, invoices, addresses, or sign-in data |
| `app_asks` | The app asks every time |

In the chat of a team agent, an Action with `approval: "none"` asks as well.
There the reason line says that the chat asks, not the app. The approval keeps
the code `app_asks`.

When a review includes complete proposed content, **Read the complete proposal**
opens the stored snapshot using the same renderer in the chat and approval
page. Approval and remembering remain unavailable until that exact snapshot
loads; a failed load offers retry. Opening the draft separately may show a newer
version. The compact card, stream and list do not include the full body.
Without a connection, both answers of an open question wait, decline
included, and the reason line says so until the connection returns, so no
answer is lost on the way. When an answer was sent but its arrival is not
confirmed, the card says "Your answer is not confirmed" and shows the result
in the same place once it arrives.

The interactive CLI loads complete content before offering approval;
`cld assistant actions content <chat> <turn> <call>` reads one pending proposal.
Cloud Login retains its existing restriction on incomplete send questions.

The review is display data, not model context or a tool result. Cloud stores it
on the tool-call message before showing the question, including calls an earlier
approval lets through. Reloads keep the same sentence, slots, and preview even
after the app changes. Scheduled turns keep the review in their run transcript.
Execution is different: after approval, AI Core resolves the review once more
and runs the Action only when it equals the snapshot; otherwise it asks again.

If no review is advertised, the approval shows the validated Action arguments.
If an advertised review fails, Cloud does not silently fall back to the weaker
display and does not execute the Action. The user may retry after the app or
resource becomes reviewable again.

A review does not alter arguments, grant permission, record consent, or replace
an app-owned safety workflow. For example, a domain fingerprint or optimistic
revision required by an Action remains part of the Action input and is enforced
again by the owning app.

### Read an Action outcome

The same card keeps one outcome line:

| Outcome | Meaning |
| --- | --- |
| Running | Cloud dispatched the call |
| Done | The app returned success, or its check confirmed the effect; the receipt states only what is certain |
| Rejected | The person declined |
| Not run | Cloud or the app confirmed nothing happened |
| Unknown | Cloud has no usable answer after dispatch |

Only an app's answer about the request itself (a 4xx) proves that an Action did
not happen. A lost response, a timeout, a cancellation, or a server-side failure
after dispatch (`ACTION_OUTCOME_UNKNOWN`, `IDEMPOTENCY_UNCERTAIN`,
`IDEMPOTENCY_IN_PROGRESS`, or any 5xx or 499) leaves the outcome unknown, and
the model gets `ACTION_OUTCOME_UNKNOWN`. A failure before Cloud sent anything
to the app, such as an unavailable registry, keeps its own code and reads as
failed. A call that was still running when its turn ended without a stop is
unknown too; when Cloud had sent it and its review has a check, **Check again**
starts that check. When a new review supplies
`check: { query, input }`, Cloud then runs that app's Query once. `done` shows the receipt and settles the call;
`not_done` shows not run and tells the model to ask before trying again.
`pending` keeps the unknown line. An unavailable or invalid check also keeps
that line. **Check again** runs only the Query once per press for a pending or
failed check, with the person's current access; concurrent presses conflict.
It never repeats the Action. A result that check settles also reaches the
Assistant in later turns, so it knows the call happened or did not. Without a
check, the card can link the object but
offers no repeat button. Background checks follow the same rules and never ask.

### Approvals from an editor

[Assistant in editors](/en/docs/ai/editors) offers approval once or for the
current chat for requests that can be remembered. An editor may approve these
automatically. Actions that cannot be undone or reach other people, such as
sending mail, deleting, sharing, or inviting, wait for confirmation in Cloud;
the editor shows the link and can only reject them. Requests with complete
proposed content also use **Confirm in Cloud**, where the full snapshot must
load before approval. Use `/approvals` in the
editor to revoke remembered choices.

## Handle approval in the UI

The Assistant's **Approvals** row in the sidebar opens a view of waiting
requests. **My account → Activity → Open approvals** lists requests across apps.
A **Pending approvals** notification and a Cloud Login push point to that
list for requests that no open chat tab shows, including a chat that keeps
running after its tab closed.
An ACP editor bridge can reject `confirm` requests but cannot approve them.
See [Action approvals](/en/docs/identity/approvals) for the lists, notification
rules, and decision channels.

The stream exposes pending actions. The shared controller provides:

- `respondToApproval({ turnId, callId }, { approved, remember })`;
- `submitFrontendToolResult({ turnId, callId }, result)`;
- `checkAction({ turnId, callId })`, returning the latest outcome check.

### One approval card

Cloud owns the decision, reason, and outcome in the Assistant chat, the side
panel, the **Approvals** list, Code pages, and apps using `Approvals` from
`@k2b/cloud/approvals/ui`. Apps supply sentence templates and
[`review.view`](/en/docs/platform/capability-views#approvals).

- In chat, a light Gustav background marks an open approval. It includes the
  proposal and stays while you edit. **Apply** requests a new review of the
  changes. Sending still needs a separate decision. **Cancel** discards your
  local edits and returns to the proposal.
- After the decision, the background clears. A successful send keeps the
  reviewed inline message above the receipt. **See everything** opens details,
  including links and content too large to show inline. When the complete
  proposal loads separately, approval waits until it has loaded.
- The compact card in other places shows the state, reason, expiry when
  available, and at most two controls. **See everything** opens the proposal
  and further decisions. Code versions and administrator reviews use the same
  `ApprovalFrame`.
- Where the Action allows it, select **Don't ask again in this chat**
  (`remember: "chat"`) in the proposal or its details. Deleting the chat ends
  that choice. The chat of a team agent does not offer it.
- On a `@k2b/ui` v2 page the card keeps the same look. Place it as
  `<Band><Canvas><ApprovalFrame … /></Canvas></Band>`; Cloud gives it the
  page's text edge.
- A place passes data and answers, never a class, a style, or a variant. The
  `approval-card-calls` rule fails on look props, on `Chat.Decision` outside
  `ApprovalCard`, and on other stylesheets that style the card.
- When an app confirms an Action itself before it runs it, `ApprovalDetails`
  from `@k2b/cloud/approvals/ui` draws the review's details exactly as the
  card does.
- In a conversation, a view's tables and key figures load their code after the
  first frame. Each holds its room until then, so nothing moves.

The **Approvals** list no longer has a band layout. A list scoped to one
resource with `link` shows nothing until a request for it waits, then the same
card.

The focused imports `@k2b/cloud/approvals/frame`, `/list` and `/navigation`
provide `ApprovalFrame`, default `Approvals`, and default `ApprovalsNavStatus`
with `approvalNavCount`, respectively. The combined `/ui` entry remains.
`ApprovalFrame` uses the public `NoticeRow` with `detail`; `secondary` is a
direct decision; its optional `shortLabel` supplies the label for narrow
containers. `detailsPlacement="quiet"` keeps the full-proposal link in the quiet
line. `details.reason` supplies the dialog's pure reason when
`reason.text` on the card includes other facts. `details.load` may prepare the
proposal module on demand; a failure stays visible with retry. Only the pending
decision shows a spinner; both decisions stay disabled until it completes.
Decision labels come from the app review, and the quiet receipt uses only the
outcome detail and time; an ask reason never implies that a message was sent.
Administrator reviews show rejection/change choices directly and keep their
change list in a section below the shared frame.

The API still accepts `remember: "always"` and applies earlier choices, but the
browser no longer offers it. A pending
approval retains `allowChat` and `allowAlways`; a website request also carries
`website`, its exact origin.

Wire `onCheckAction` to `checkAction` and propagate failures so the card can
show recovery. Core serves
`POST /api/ai/conversations/:conversationId/turns/:turnId/calls/:callId/check`
for the conversation owner in a signed-in session; a session of the Cloud app
may check only calls of turns started in the app. API keys and other clients
get `403`. Unknown calls return `404`. Calls without a check, and a
second press while one check runs, return `409`. The executor and a person's
press claim the check with one conditional write, so only one runs at a time and
a settled result is never replaced; a claim whose worker stopped goes stale after
a minute and can be checked again. A settled check answers again
with its stored result without running the Query, so a client whose response
got lost can recover. The response is `{ state, receipt?, at }`.

The owning app sets this policy in its manifest. In a chat, users and
administrators cannot loosen it; a user can only remember an approval where the
Action offers it. Users can list and revoke the choices that apply everywhere under
**Assistant settings > Approvals**, and those of one chat under
**Secrets & approvals** in the chat's context panel
(`GET /api/ai/approval-preferences?conversation=<chat>`). Revocation is
ownership-scoped and takes effect on the next matching call. A routine
or mandate never uses a remembered approval; it runs only on its own grants.

`code_secret` requests private entry through a Secret card in the conversation.
The model supplies only the name and destination, and receives only
`{ configured, name }` and at most one fixed `guidance` sentence; after a saved automation secret it submits the version
and says from that result whether it waits for approval or can be switched on. With `target: { code, pathPrefix }`, the browser first
checks editor access and the destination, then writes to that automation through
Core. An existing automation secret keeps its stored destination; only its
value changes, and `guidance` says when the stored destination differs from
the requested one. Without `target`, it keeps the existing personal chat-secret contract.
See [Private entry in Gustav](/en/docs/platform/code-secrets#ask-for-private-entry-in-gustav)
for validation, conflicts and the write-only boundary. Never put a credential
in chat, a survey, a tool argument or a Code source file.

### Allow a website for a chat

Code Mode's `cloud.http.fetch` asks for every request by default. When a
request only reads, the card says that it reads data from the website and
offers **Allow this website for this chat**. A request only reads when it uses
GET or HEAD without a body, and every header it sends is one of the following,
with a plain value of at most 128 characters:

- `Accept`, `Accept-Language`, and `Range`, which name the response the code
  wants;
- `User-Agent`, which names the client;
- the cache validators `If-None-Match` and `If-Modified-Since`.

None of these headers carries a credential, overrides the method, or changes
where the request goes, and Cloud forwards no cookie or Cloud sign-in, so the
request stays an anonymous read of the same origin. The code chooses their
values just as it chooses the URL path and query, which the approval already
sends to that website. They reach no other website and add no credential. A
receipt shows only the method and URL, so the 128-character limit, the one the
Fetch standard sets for headers a browser sends without a CORS preflight, keeps
what the code can send beside the URL small.

Every other request asks every time, and its card keeps the warning that it may
change data or incur charges. That includes a secret reference, a header that
one of the person's secrets in this chat is bound to, `Authorization`,
an API key header, a method override, `Content-Type` or `Content-Language` (a
read has no body to describe), a longer value, and every other header. The HTTP
service never accepts `Cookie`, `Proxy-*`, or the other headers it controls, so
a request with one of them fails before it asks.

Cloud derives the website from the stored request on the server, never from
the model or the browser. Afterwards, requests in this chat are allowed without
asking only if all of these hold:

- the request has the exact same origin, so scheme, host, and port match;
- it is GET or HEAD without a body, with only the headers above and no secret
  reference;
- a person started the turn in a signed-in browser session, or their personal
  Code started an owner-authorized turn with `core.ai.chat.send`; routines,
  mandates, `cld`, API keys and other delegated credentials do not qualify;
- the code runs in that chat's own context;
- it is a chat with an agent of the person, or their private chat. In the chat of a team agent
  every request asks.

Website approvals are never offered as **Always**. `cld`, an API key, or
another delegated credential may approve the single request, but cannot
remember the website. Each request let through this way appears in the chat as
a receipt with its full URL, query included, from the moment it goes out, so a
run or read that fails afterwards keeps it. The receipt and the chat's
**Secrets & approvals** dialog both revoke it with one click. The
remembered-approval name is the reserved `website:read`, which no tool or
Capability can use.

The operator of an allowed website still sees every full address the code
requests, including the query, and the headers above, which may carry data from
the chat. Approve only websites you would let read what the chat contains.

A website approval covers its own origin, never a website it redirects to.
Code Mode does not follow redirects, and `fetch_file` stops at a redirect to
another origin, so the model must read that address directly, which asks.
`web_extract` reads through Firecrawl, which follows redirects on its side.
Its receipt names where the read ended, and content from another origin is not
returned, but the request has reached that origin by then. A website with an
open redirect can therefore pass an address it receives on to another website.

Web extraction and the reading view use hosted Firecrawl at `api.firecrawl.dev`.
Cloud accepts only HTTP or HTTPS page addresses without URL credentials and
checks both the requested and returned address against its hostname and IP
literal rules. A rejected returned address yields no extracted content.
The connection to the Firecrawl API does not follow redirects. Each API request
has a 30-second deadline, and extracted Markdown is limited to 1,000,000
characters; a longer page sets `truncated: true`.

### Read web pages with provenance

`web_search` never asks. `web_extract` and `fetch_file` read an address
without asking only when the chat supplied it: the person wrote it in a
message, `web_search` returned it, or a page read earlier links to it. The
address must match one of these as a whole; a host and path that only appear
inside a longer address do not count. A message another chat sent counts as
none of these. Any other address, such as one the model built from other data
or found in a mail, shows an approval card with the full URL and the same
website choice as an HTTP request. Cloud tools use per-call reviews for their
question and outcome wording, just like app Actions. A web read names the
site in its question, keeps the full address in an Address preview row, and
uses the `sends` reason with the explanations about address provenance and
sending the full address to the website. A refused read fetches nothing. A routine
cannot ask, so such a read fails there; its own prompt counts as the
person's message.

Links of a page read earlier count as supplied, so a page can offer the model
addresses to choose from. A page someone else controls can list links that
differ in one detail and tell the model to pick one according to data from the
chat; each such read then tells that website one choice. When a chat holds
data that must not leave it, read pages only from sources you trust.

### Offer a reading view to the person

`readWebPageForPerson` and `WebReaderResultSchema` from `@k2b/cloud/ai` let an
application offer Markdown from the same Firecrawl service as `web_extract`.
The application must check that the person [may use the
chat](/en/docs/ai/chat-runtime-and-streaming#who-may-use-a-chat) before
passing its internal conversation UUID. The same address rule applies:
provenance in that chat or a remembered website approval for that chat allows
the read; otherwise `confirm` returns the full URL for the person to approve
with a second request containing that URL and `confirmed: true`.

The reader requests fresh content, removes images, and returns `contentAt`
with the Markdown. A redirect needs its own address permission, except a
same-origin redirect after explicit confirmation; otherwise it returns
`redirect_blocked` without content. Empty or failed reads return `unreadable`.
Without a configured Firecrawl key it returns `unavailable`. Assistant exposes
`GET /api/assistant/workspace/web-reader` with `{ available }` so clients can
open links in the person's browser when the service is unavailable.

See [Resource authorization](/en/docs/identity/authorization) for the domain
permission check.

Server tools may await `context.reportProgress?.(message)` to publish a short,
localized status in the active tool row. Report phase changes rather than every
poll. This status is presentation only: do not include payloads or secrets, and
continue to return the authoritative result from the tool.

A server tool may also await `context.reportResult?.(result)` to show a durable
intermediate result in that same tool block while it continues. Cloud validates
it against the declared output schema and the turn's tool-result character
budget. The callback updates presentation; the tool must still return its final
result. Persist recoverable state before reporting it. The native map tool uses
this for a saved loading snapshot, then returns a compact reference to the
completed map.

## Maintain a chat working plan

`todo_write` is an immediately available server tool for multi-step work. It
replaces the complete plan with `{todos:[{id,content,status}]}` and returns that
validated plan. IDs stay stable when tasks are renamed or reordered. Status is
`pending`, `in_progress`, `completed`, or `cancelled`; at most one item may be
active. An empty list clears the plan. Plans allow up to 50 short tasks, each
with at most 500 characters, to keep the working context bounded.

The runtime stores successful updates as normal tool results in the originating
conversation. Failed calls do not replace the plan. Snapshot reads include the
latest checkpoint independently of history pagination. Compaction preserves an
exact plan checkpoint alongside its summary; fork and retry follow the selected
history rather than importing a later plan. A plan records intended and completed
work; it neither executes actions nor grants permission.

## Portable view descriptions

Notebooks and `cloud.chart()` use the same description and validator. Cloud
owns adjacent `{block: "stats" | "table" | "group" | "details" | "explorer", ...}`
nodes, including Cloud reference cells. Existing saved `{view, ...}` envelopes
remain valid; `cloudAiViewDescription()` from `@k2b/cloud/ai` converts validated
views to nodes without changing their chart or table data.
