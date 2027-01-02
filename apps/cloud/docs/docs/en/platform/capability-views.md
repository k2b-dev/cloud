---
title: Capability views
navTitle: Capability views
section: Platform services
order: 553
description: Show a capability result, an approval's details, and a search preview with the same declarative blocks.
tags: [capabilities, views, blocks, approvals, search]
updated: 2026-12-30
---

# Capability views

A capability returns `data` for machines and, optionally, a `view` for people.
Gustav reads `data` as before. The person sees the view. The terminal and MCP
receive the same view as text.

A view uses one block vocabulary: the same components draw a result in the
conversation, the details of an approval, and the preview of a search hit.
[Code pages](/en/docs/platform/code-sdk#return-a-page) are HTML in a sandboxed
frame instead. A view has no state, no
script, no markup, and no expressions. Cloud checks every view before anyone
sees it.

## Where a view appears

| Place | Who supplies it | What Cloud adds |
| --- | --- | --- |
| Result of a Query or Action | `CapabilityResult.view` | The origin line "App · Title", **Open large**, and the data toggle |
| Approval of an Action | `review.view` of the Action's review | Head, sentence, reason, expiry, answers, and outcome line ([Approvals](#approvals)) |
| Preview of a search hit | The `view` of the result of the Type's `reader` | App, title, and **Open in App** ([Search previews](#search-previews)) |
| Dashboard widget | The `view` of a Query declaring `widget` | Tile title, size, settings and local loading or failure states ([Dashboard widgets](/en/docs/platform/dashboard-widgets)) |

There is no third contract field. The search preview calls the reader of the
active hit, so the reader's permission check applies.

Views are how apps show results, and Gustav uses the same blocks for his own:
the `show` tool, the `chart` and `card` tools, and `cloud.view(blocks)` in a
code run, which `present` shows. Cloud checks them with the same validator in
the result place, without data bindings, app images or a `then` on a `Choice`;
the answer to Gustav's choice comes back to him as the person's message
([Tools and approvals](/en/docs/ai/tools-and-approvals)). Agent-written HTML
never appears in the conversation: it belongs to Code pages.

## Return a view

```ts
return ok({
  data: { matches, categories },
  summary: "8 similar objects, 23 sales since 2019.",
  view: {
    version: 1,
    blocks: [
      {
        kind: "Cards",
        title: "Similar objects",
        items: { from: ["matches"] },
        card: { id: ["id"], title: ["title"], subtitle: ["meta"], image: ["imagePath"], facts: [{ label: "Hammer price", value: ["hammer"] }] },
      },
      {
        kind: "Choice",
        id: "category",
        title: "Which category fits best?",
        mode: "one",
        options: { from: ["categories"] },
        option: { id: ["id"], title: ["label"], subtitle: ["hint"] },
        submit: "Narrow down",
        then: { query: "art.query.search-similar", input: { objectId: "o_81" }, field: "categoryId" },
      },
    ],
  },
});
```

Values stand in the view directly or point into `data` by path:

- `{ from: ["matches"] }` takes a list from `data`. It is allowed for
  `Stats.items`, `Table.rows`, `Detail.items`, `Cards.items`, `List.items`, `Choice.options`,
  and the value lists of a chart.
- Mappings such as `card.title: ["title"]`, `option.id: ["id"]`, or a table
  column's `path` are relative to each item.
- A path is a list of literal own property names, at most 16 segments.
  `__proto__`, `constructor`, and `prototype` are rejected. There are no dotted
  strings, templates, or conditions.

Cloud stores the raw result and binds the paths when it reads it, on the
server, so the server render and the first browser render agree.

Write every label in the language of the request (`context.locale`). Cloud's
own words, such as "Open large" or "Chosen by you", follow the reader's
locale.

## Blocks by place

| Block | Result | Approval | Search preview | Widget |
| --- | --- | --- | --- | --- |
| `Section`, `Text`, `Heading`, `Notice` | yes | yes | yes | yes |
| `Stats`, `Table`, `Detail`, `Chart` | yes | yes | yes | yes |
| `Cards`, `Image`, `Explorer` | yes | yes | yes | yes, no `Cards.choose` |
| `Timeline`, `List`, `Figure`, `Ticks`, `Status`, `Links` (view level 2) | yes | no | yes | yes |
| `Link` | Cloud paths of the app, resource links, `https:` | Cloud paths | Cloud paths | same as Result |
| `Form` | yes | no | yes | yes |
| `Choice` | yes | no | no | no |
| `Draft` | no | yes | no | no |

New and changed blocks:

| Block | Fields |
| --- | --- |
| `Text` | `text`, `format?: "markdown"`: Markdown draws through Cloud's safe renderer (no raw HTML, no remote images); terminals and the model read the source |
| `Cards` | `title`, `items`, `card: { id, title, subtitle?, image?, imageAlt?, badges?, facts?, rating?, price?, href? }`, `choose?` (the `id` of the tree's `Choice`), `empty?`, `width?` |
| `Image` | `src`, `alt`, `ratio?`, `caption?` |
| `Detail` | Each item may add `before` (the old value, shown struck through), `type: "status"` with `states` as in `Table`, and a number `format` as in `Stats`, which formats `value` and `before`; `unit: "B"` reads as a size (`2.4 MB`, `-1.2 GB`, `0.5 B`; `decimals` fixes its digits). When `before` and `value` differ but would read alike, both show more digits. A number without `format` shows as given. An item whose `value` is `null` or empty is left out; when an Action clears a field, send `before` or say so in words. Terminals and MCP read the same text |
| `Table` | A column names a `path` instead of a `key`; optional `rowId` and `rowHref`; `footer`, one more row under the rows such as their sum, read with the same paths and with cells only where a column reads one; a column `type: "ref"` holds Cloud objects (see [References](#references)) |
| `Explorer` | `title`, `subtitle?`, `columns` (`{ id, label?, type: "text" \| "number" \| "date" \| "datetime" \| "ref", format? }`), `rows` (objects keyed by column id, at most 3,840), `views` (1 to 6 charts of the rows: `bar`, `line`, `scatter`, `heatmap`), `controls?: { filter?, step?, compare? }`; see [Explorers](#explorers) |
| `Choice` | `id`, `title`, `description?`, `mode: "one" \| "many"`, `options`, `option: { id, title, subtitle? }`, `submit`, `then?` |
| `Form` | `id`, `title`, `description?`, `fields`, `submit`, `then: { query } \| { action }`, `input?` (fixed capability input) |
| `Draft` | `context?` (read-only rows, text or people) and `fields` (`text`, `textarea`, or `select`) |
| `Timeline` | `label` (one sentence for a person who cannot see the bar), `from` and `to` (whole hours), `now?` (hours with a fraction, from the server), `spans` (at most 48: `start` before `end`, `label`, `color?`) |
| `List` | `title?`, `items`, `empty?`, and `row: { id, title, subtitle?, meta?, time?, icon?, color?, state?, person?, people?, units?, href?, action? }`; see [Lists](#lists) |
| `Figure` | `value` (at most 24 characters, such as `8,4°`), `icon?`, `text?`, `range?: { min, max, low, high, label, stops? }` (at most 8 stops of `{ at, color }`), `foot?` |
| `Ticks` | `label` (one sentence: what, over which time, what happened), `slots` (1 to 96 of `ok`, `warn`, `bad`, `none`, oldest first), `foot?` |
| `Status` | `items` (1 to 6 of `{ tone: "ok" \| "warning" \| "error" \| "neutral", text }`): a dot and words each |
| `Links` | `label`, `items` (1 to 24 of `{ label, href, icon?, color? }`): one line of places, each with its tinted sign; `href` never an `https:` address |

A `color` is a data colour as `#rrggbb`, such as a calendar's. It never carries
meaning; states keep their tones.

Key figures (`Stats`) share a strip. Each has a leading value, an optional
sign tinted by `tone`, and one quiet line underneath. Without a sign, `tone`
colours the figure itself. A negative figure reads red. A `Detail` shows its
title and a label column, with earlier values after the new ones.

The host chooses the surface. In Gustav, charts, tables, figures, details and
images sit directly in the answer. Only an open approval has a tinted
background. Tables use horizontal rules between rows. Search previews and
dashboard widgets keep their own panels. Blocks
take `width` (`third`, `half`, `twoThirds`, `full`) as a share of the row; a
narrow place stacks them.

## Lists

A `List` shows rows of things. Like `Cards`, each `row` entry is a path
relative to the item, and `items` may point into `data`:

```ts
{
  kind: "List",
  items: { from: ["events"] },
  row: { id: ["id"], title: ["title"], subtitle: ["place"], time: ["start"], color: ["color"], state: ["state"], people: ["people"] },
}
```

| Field | Value at the path |
| --- | --- |
| `id`, `title` | Required text; a title at most 200 characters |
| `subtitle`, `meta` | Text of at most 200 characters: a second line, or a quiet note after the title such as `vor 12 min` |
| `time` | Text of at most 24 characters, such as `08:30` |
| `icon` | A Tabler class such as `ti ti-notebook` |
| `color` | `#rrggbb` |
| `state` | `past` (quieter) or `current` (running now, tinted) |
| `person` | The name of the person the row is about, at most 200 characters; the row leads with their face |
| `people` | At most 8 names of at most 200 characters each, shown as a stack of faces |
| `units` | `{ filled, total }` whole places, `total` 1 to 24 |
| `href` | A Cloud path or resource link, with the same rules as `Link`. Never an `https:` address: a row has no room to name the host it leads to, so use a `Link` block |
| `action` | `{ label, href }`: `label` is literal (at most 24 characters), `href` a path, with the same rules as `href`. One framed link at the row's end, such as **Prüfen** |

The mapping decides how the rows are drawn. A field outside the form's list is
rejected:

| Mapping | Form | Fields beside `id` and `title` |
| --- | --- | --- |
| has `units` | Filled places: a tick per place, open places outlined in amber, and the count beside them. Every row needs `units` | `meta`, `href` |
| has `time` | An agenda: the time in front (empty for a row without one), a stroke in the row's colour, the people at the end | `subtitle`, `color`, `state`, `people`, `href` |
| neither | Rows that lead with the person's face or the row's mark; a person who is not the title is named in the note | `subtitle`, `meta`, `icon`, `color`, `person`, `people`, `href`, `action` |

In a chat agenda, the whole row opens its `href`. Hover or keyboard focus
highlights the title and arrow. Rows without a link remain plain.

An `action` is a link, never a button that changes something; a change stays a
capability Action with its approval.

## View levels

A new block kind raises the **view level**, and so does a new kind of form field.
Level 1 is every release before the level existed; level 2 adds `Timeline`,
`List`, `Figure`, `Ticks`, `Status` and `Links`; level 3 adds the form fields
`date` and `datetime`.

- **An app declares nothing.** It returns the blocks it wants; the `@k2b/cloud`
  it is built with knows each kind's level.
- **The caller names its level** in the `x-cloud-view-level` header: Core for
  what it draws itself (Gustav, choices, MCP, search previews, dashboard tiles), the capability
  client for a page. Core never asks for more than it knows, and passes on the
  level of any other caller. A page also names its level when it asks Core for a
  search preview, a dashboard tile, a form's answer or a chat, because it can be
  older than Core. A page that names none gets level 2.
- **A chat keeps the whole result.** Core stores what the app returned and sends
  each page the blocks of its level. A tab that was open during an update shows a
  newer block as text and draws it after a reload.
- **A caller of a lower level gets text.** The app sends a newer block as a
  `Text` with the words a terminal reads, in the same place; `data`, summary and
  older blocks stay. A form with one field of a newer level becomes text as a
  whole, with its title, labels and first values, never a form with a field
  missing; a form without such a field stays a form. An older Core sends no header and counts as level 1, so an
  app may move to a newer `@k2b/cloud` before its Core does. When the words do
  not fit the result limit, the view is left out and `data` stays.
- **A retained Action result** is adapted to whoever retries: a caller of a lower
  level gets the words, with the same key and without a second call. Words stay
  words: a result stored for level 1 is not drawn again for level 2. A retained
  view this release cannot read is left out, for example after Core went back
  to an older release that has the level; `data` always stays, so the retry
  learns that its call succeeded.
- **Minimum host:** to see the drawings instead of their words, Core needs the
  release that brought the level. Update Core first when that matters; nothing
  fails in the other order.

An app built with an older `@k2b/cloud` that returns a kind it does not know
still fails its own validation.

## References

A table column with `type: "ref"` holds Cloud objects as
`{ type, id, title? }`, such as the customer of an invoice. A titled object
reads as its title and opens through Cloud (`/open/<type>/~<id>`), which checks
the reader's access. An object without a title reads as "Not available",
without its id and without a link: it is one this person may not read, or one
that is gone. The title is a name, never access.

An app names only its own objects, whose type starts with its app ID
(`finance.customer` for the app `finance`). When a result or an Action's
review arrives, Cloud drops every title the app wrote for another app's
object, before it is stored or shown, and drops them again when it reads a
stored result. Those objects get their names from their own apps, for the
person who reads the view:

- The search preview asks the owning apps' readers for the names this person
  may see.
- In a conversation and on the dashboard such objects read as "Not available"
  until their hosts name them the same way.

A host or a stored view names its objects with `untitledBlockReferences`, the
owning apps' readers, and `nameBlockReferences`, never with the titles a writer
supplied.

## Explorers

An `Explorer` shows one dataset as several charts and the table of the rows
shown. `controls.filter` names a column whose values the reader shows or
hides, `controls.step` a column the reader steps through, such as the year,
starting at its last value, and `controls.compare` adds a second step to line
and scatter charts. It follows the rules of Gustav's explorer views: every
column a chart, filter or step names exists and is not a reference, a filter
has at most 8 values and a step at most 480, and a chart draws at most 480
points of one series in one step. A broken rule fails with `blocks_explorer`;
its `cause` lists each rule with its place, such as
`{ path: ["views", 0, "y"], message: "Unknown column id; …" }`.

## Limits

Dashboard views use the `widget` place. Its tile budget overrides the general
node, row, column and form field limits below:

| Widget size | Nodes | Total Table rows, Cards items and List items | Table columns | Form fields |
| --- | --- | --- | --- | --- |
| `small` | 6 | 3 | 2 | 2 |
| `medium` | 8 | 3 | 4 | 3 |
| `large` | 16 | 8 | 6 | 6 |

A widget may include one form within its field budget.
Choice, Draft, Button, page Forms and `Cards.choose` are forbidden. Links use
the result place's rules. A limit violation throws `blocks_limit`.

| Limit | Value |
| --- | --- |
| Nodes per view | 256 |
| Depth | 12 |
| Rows, cards, and options per block | 200 |
| Table columns | 20 |
| Chart series, values per series, marks | 8, 480, 3,840 |
| Key figures | 6 |
| Detail rows | 100 |
| Draft or form fields | 40 |
| Open choices per view | 1 |
| Forms per view | 1 |
| Drafts per view | 1 |
| Result with its view | 256 KiB of UTF-8 JSON (the result limit) |
| Review without its view | 32 KiB |
| Review view | 16 MiB; a view with a `Draft` at most 256 KiB |

Cloud checks the data before it binds, budgets the binding, and checks the
bound tree for the place. A result whose view breaks a rule fails as an invalid
application response; Cloud never drops or shortens a block silently.

## Links and images

- **Images** load only from the answering app's own registered routes, as
  root-relative paths such as `/art/images/m_12`. Cloud never loads a picture
  from another server; `https:`, `data:`, and protocol-relative sources are
  rejected. The page keeps `img-src 'self'`. Serve a remote picture through your
  app's route, as Mail does for external images. Without `alt`, the card title
  is the text alternative.
- An `Image` is at most 24 rem wide; beside its `Detail` in an approval it is
  a 6 rem thumbnail in 4:3. With `ratio` the picture keeps that place from the
  first frame, and a caption adds its line below instead of shrinking it. A
  picture is never cropped: one of another shape is fitted whole into its
  place, centred on a muted ground. The same ground shows while the picture
  loads and, if the picture cannot be shown (missing, refused, or not yet
  drawn), a quiet stand-in with `alt` as its label. What follows the picture
  never moves.
- A browser image cannot read `202` with `Retry-After`, so a picture that is
  still being drawn fails like a missing one. Cloud then waits on the muted
  ground and asks your route twice more, 2 s apart, with `retry=1` and
  `retry=2` added to the query (before any `#fragment`), before the stand-in
  shows. A route that answers
  `202` should draw a picture within those 4 s; ignore the `retry` parameter and
  check access on each request as on the first.
- The view carries a path, never a lease. Check the reader's access on every
  request to the image route, as for a download, and answer a picture the
  reader may not see exactly like a missing one. Send `Cache-Control: private`
  (or `no-store`) with `Vary: Cookie, Authorization`, so no shared cache keeps
  a copy.
- **Links** in a result go to a path of the answering app, a Cloud resource link
  (`/open/<type>/~<id>`), or an `https:` address. Links in an approval or a
  search preview stay on Cloud paths. Encoded separators, dot segments, and
  `javascript:` are rejected.
- App blocks never draw a filled button or the head of an approval. Inside an
  approval, Cloud labels the app's part "Details from App".

## Choices

A `Choice` asks the person to pick one or more of the view's options. Only the
person can answer it:

1. The answer button is active while no response runs and the choice is open.
2. The browser posts `{ turnId, toolCallId, blockId, ids }` to
   `POST /api/ai/conversations/:id/choices`. Cloud binds the stored result
   again and checks the ids; otherwise it answers `409`.
3. Cloud writes the person's message with the choice and starts a response.
   Gustav reads the choice as the person's own message and cannot write one
   itself.
4. With `then`, Cloud first calls that Query of the same app with
   `then.input` plus `{ [field]: id }` (a list for `mode: "many"`), marked with
   the origin `choice`. `then` never names an Action; Actions always go through
   an approval.
5. A newer open choice of the same app closes older ones ("No longer open").
   After an answer and after a reload, the chosen options stay marked with
   "Chosen by you" and the time; the block is read-only.

An API key, OAuth token (such as `cld`), or delegated credential receives `403`
when trying to answer a choice.

Set `choose` on `Cards` to draw the choice's options as those cards. Card `id`s
must match the choice's option ids.

## Forms

A result, search preview or dashboard widget can carry one `Form`. Approvals use
`Draft`; Code pages keep their own form contract. A view form names its next
capability with `then: { query: "catalog.query.search" }` or
`then: { action: "catalog.action.save" }`, always in the answering app.
Field names are unique and cannot overlap keys in fixed `input`.

Every field has `kind`, `name`, `label`, optional `hint`, and optional
`required` (false by default). Its optional `value` is an initial value,
checked against the same rules as a submission.

| Kind | Options |
| --- | --- |
| `text` | `pattern?`, `minLength?`, `maxLength?` (at most 200), `placeholder?`; string value |
| `multiline`, `markdown` | `maxLength?` (at most 10,000); string value |
| `number` | `min?`, `max?`, positive `step?`, short `unit?`; JSON number value. Steps start at `min`, or zero when omitted; the field rounds to the declared step. Without `step` any decimal is accepted and stays as entered |
| `date` | `min?`, `max?`; a day as `YYYY-MM-DD`, see [Dates and times](#dates-and-times) |
| `datetime` | `min?`, `max?`; one moment as an ISO date and time with its zone, see [Dates and times](#dates-and-times) |
| `choice` | `mode: "one" \| "many"`, 1–200 `options: { value, label }` with unique values; a string value for one, a list of distinct strings for many |

Two number fields that follow each other share a row where the place is wide
enough, when both or neither have a hint. Every other field takes the whole
row. The button of a form that leads to a Query ends with an arrow.

Text defaults to a maximum of 200 UTF-16 code units; multiline and Markdown
default to 10,000. `minLength` and `maxLength` count UTF-16 code units, like
HTML `maxlength`. Pattern sources contain at most 200 code units and always
match the whole value, case-sensitively, by Unicode code point. Do not add
`^` or `$` anchors.

Patterns support literals, escaped metacharacters, `.`, `\d \D \w \W \s \S`,
character classes with ranges and negation, groups `(…)` and `(?:…)`,
alternation `|`, and `? * + {n} {n,} {n,m}` repetition. `\d` and `\w` use
ASCII digits and word characters; `\s` uses ECMAScript whitespace. A dot
excludes line terminators. For example, `[A-Z]{2}-\d{4}` matches `AB-1234`.
Backreferences, lookarounds, named groups, flags, lazy or possessive
quantifiers, Unicode property escapes, and word boundary escapes are rejected
with a validation reason.
Escape a literal slash as `\/`. Renderers must use the shared matcher and
never put the raw source into `<input pattern>`: HTML uses different
`v`-flag semantics.

Cloud uses a bounded matcher without backtracking, including for nested
repetition. Counted repetition bounds cannot exceed 100; patterns compiling to
more than 400 states fail as "Pattern too complex". All form fields in a view
together may compile to at most 1,000 states. A value has at most 200 code
units, so a full view check visits at most 200 × 1,000 = 200,000 states, each
at most once per input position. One visit tests a character against a class
of up to about 200 entries, so the worst case is a few milliseconds per
submission. Compiled patterns use a bounded cache of 256 sources. Cloud rejects
excess forms and fields before parsing, then compiles patterns and checks
initial values once during host validation; binding checks only shapes.

Cloud keeps the issued view and checks a submission against it. The pure
`checkFormValues` helper rejects unknown fields and checks required values,
types, lengths, patterns, number bounds and steps, days and moments with their
limits, and choice membership.
Missing, null, empty-string, or whitespace-only optional values become `null`
and skip pattern, minimum-length, and option checks. Required empty values
return `required`. A moment takes its one form. Other strings stay unchanged.
Number steps are checked
exactly against the numbers' shortest decimal representations, including
exponent notation.
An invalid submission returns stable field error codes: `required`, `type`,
`pattern`, `too_short`, `too_long`, `too_small`, `too_large`, `step`, `option`,
or `unknown_field`. An invalid whole payload reports `type` under the reserved
`$form` key, exported as `FORM_ERROR_KEY`. `formInput` merges checked values
with fixed `input`.

Use a Query to look up data or an Action to change it. For example, a
reader can offer a filter in its preview.

```ts
{
  kind: "Form",
  id: "available",
  title: "Check availability",
  fields: [{ kind: "number", name: "quantity", label: "Quantity", min: 1, step: 1, required: true }],
  submit: "Check",
  then: { query: "catalog.query.availability" },
  input: { item: "item-42" },
}
```

Here, `item` is the fixed resource ID for a Query with `target: "item"`.
Cloud separates the target and references from the input using the operation's
declaration. The receiving app must check access again.

### Dates and times

`date` is a day of the calendar. It has no time and no zone: the day the person
picks is the day the app receives, wherever both are. `datetime` is one moment.
The person sees and enters it in their own time zone, and the app receives the
same moment.

An app that rents bikes can ask for both:

```ts
{
  kind: "Form",
  id: "rent",
  title: "Rent a bike",
  fields: [
    { kind: "date", name: "day", label: "Rental day", required: true, min: "2027-05-01", max: "2027-09-30" },
    { kind: "datetime", name: "back", label: "Back by", value: "2027-05-01T18:00:00+02:00" },
  ],
  submit: "Rent",
  then: { action: "bikes.action.rent" },
  input: { bike: "city-7" },
}
```

The Action `bikes.action.rent` receives
`{ bike: "city-7", day: "2027-05-01", back: "2027-05-01T16:00:00.000Z" }`.

- **What you declare.** `min`, `max` and `value` of a `date` are days as
  `YYYY-MM-DD`. Those of a `datetime` are ISO moments that end in `Z` or in an
  offset such as `+02:00`; seconds may be left out. A moment without a zone is
  refused, because it would mean another time for every reader.
- **What the app receives.** A day arrives as `YYYY-MM-DD`. A moment always
  arrives in UTC as `YYYY-MM-DDTHH:mm:ss.sssZ`, also when you declared its first
  value with an offset. Without an entry both are `null`.
- **Limits.** `min` and `max` belong to the allowed values. A view fails its
  check when a day does not exist, `min` is after `max`, or the first value lies
  outside the limits.
- **Errors.** `type` is a day or moment that does not exist or has another form,
  `too_small` is before `min`, `too_large` is after `max`. The field names the
  limit as the person writes dates. A limit with seconds reads as the first or
  last whole minute that is allowed, because people enter minutes.
- **Half an entry.** A day without its time, or a time without its day, is not
  empty. The form asks for the missing part and sends nothing, also when the
  field is optional.
- **When the clocks change.** For a time that the clocks skip, the app receives
  the one after the skipped hour: 03:30 for 02:30. The field keeps 02:30, so it
  counts as entered when the person then corrects the day. A time that comes
  twice is the first of the two. In both cases a line under the field says so. A
  first value keeps its exact moment until the person changes it, so it can also
  be the second one.
- **In a chat.** The message that shows the person's entry writes the day and the
  time in the person's language and time zone. A time names that zone, because
  the model reads the same message.

Both fields need [view level](#view-levels) 3. The value reads as a day or a time
in the zone of the reader; do not repeat the time in `hint`, because you do not
know that zone.

In search and on the dashboard, Core keeps the form for 15 minutes in the
session that received it. The browser sends the issued ID and field values.
A successful response replaces the preview or tile with the next view.
A widget pauses live updates while someone edits a field or reviews a change.
Its form belongs to the settings the widget was asked with. When the person
applies other settings, the dashboard asks before it discards an entry and then
removes the old form at once.
In chat, the conversation holds the original form. The person can ignore it,
or submit it once to add an entry and get the result in a new card. The form
stays answered when the person has an earlier message answered again, and its
answer cannot be edited or sent again.

Submitting runs `then` as the person. In chat, in search and on the dashboard,
the submission is the person's decision only for an Action that asks for nothing:

| The form's Action | After submission |
| --- | --- |
| `approval: "none"` | Runs once |
| A silent policy or `approval: "rememberable"` | Runs once when the form shows every value and the live review names a scope |
| The same, with fixed `input` or a review without a scope | Shows the review and waits for confirmation |
| An `ask` policy, or `ask` in the live review | Shows the review and waits for confirmation |
| `destructive` or `openWorld` | Shows the review and waits for confirmation |
| Neither a policy nor `approval` | Shows the review and waits for confirmation |

In [the chat of a team agent](/en/docs/ai/tools-and-approvals#approve-capability-actions)
every Action waits for confirmation.

Deleting and sending always wait for this separate confirmation. A form that
shows every value, a remembered approval, or `chat: "automatic"` does not
replace it. Return `review()` from an Action that asks: without a proposal
to confirm, Cloud does not run it from a form. If the proposal changes
before confirmation, Cloud asks again. Make a value a field, for example the
target as a `choice`, when the submission should decide about it. In chat, an
approval that the person remembered for the scope also covers fixed `input`.
Actions that Gustav initiates follow the full approval policy.

When the app refuses a submission with a `4xx` error, the form stays open with
the error's `message` and the entered values. Core issues it again with a new ID
and a new idempotency key. After a `5xx`, a cancelled request, or an uncertain
idempotency error, Cloud says that the outcome is unclear and closes the form.
That message stays until the person reloads the form.

While the search is open, every hit keeps its own entry: a running request, an
open review and an unclear outcome are still there when the person comes back
from another hit. An answer that arrived meanwhile waits there too.

## Approvals

An Action review returns `review.view` for the thing it changes. Cloud draws
the rest with one approval component in every place; see
[Approval card](/en/docs/ai/tools-and-approvals#one-approval-card).

| Before | Now |
| --- | --- |
| `preview.kind: "message"` with `content.message` | `Draft`: sender, recipients, and attachments as `context`; subject `text`, body `textarea` |
| `preview.kind: "page"` with `content.page` | `Draft`: place as `context`; title `text`, content `textarea` |
| `preview.kind: "event"` | `Detail` (title, time, place, attendees) |
| `preview.kind: "task"` | `Detail` with a `status` row; a `Table` for a checklist |
| `preview.kind: "file"` | `Detail`, with an `Image` from your own route for pictures |
| `preview.kind: "rule"` | `Text` for what it does and `Detail`; what it may do stays in `consequences` |
| `preview.kind: "fields"` with `before` | `Detail` with `before` |

Cloud keeps an open approval's view as it was asked. When a later release
cannot show that view in an approval, the approval says that it needs a new
review: it can be declined, not approved, and its recorded digest stays.

Chat highlights only open approvals, including edits to their proposals. A
`Form` stays on the normal chat background. If submitting it leads to an
Action that requires approval, the new request gets the highlight.

A `Draft` is a small form for any app. An inline send proposal with a
`subject` text field and a `body` text area reads like a message. **Edit**
shows the labeled fields when the draft allows changes. Each
field `name` must be a top-level key of the Action's input. Things that need a
picker, such as people, places, or files, stay read-only `context` rows; offer
a review link with `rel: "edit"` to change them in your app. Mail never makes
recipients editable in the conversation.

## Search previews

A Type whose `reader` returns a `view` gets a rich preview in Universal Search.
The browser calls `GET /api/search/preview?type=<type>&id=<id>` for the hit the
person rests on, 150 ms after the last move, cancels the previous request, and
keeps answers while the dialog is open. Cloud calls the reader as the person and
binds its view for the `preview` place, which allows no `Choice` and no
`Draft`. Without a reader view, on an error, a timeout, or without access, the
column shows the search facts (`metadata`, `preview`, `previewUrl`) as before.

The hits keep a 360 px column; the preview takes the rest of the dialog. In
it, a `Detail` is a framed panel with its title, a label column and a line
between its rows, and an earlier value is struck through. A button left of **Close** maximizes the search
to nearly the whole window, with 440 px for the hits; the browser remembers the
choice. On a phone the search already fills the screen and the preview opens as
its own page. Files' `entry.read` puts the picture of an image file before its details. The
picture is the large preview Files already draws (at most 1280 px on its long
side), served by `GET /api/filesv2/entries/<entry ref>/image?rev=<revision>`.
That route checks the person's read access on every request, with the same check
as a download, and answers `404 not_found` for an entry that is missing,
refused, in another person's storage, not an image, or has no drawable
preview; `202` with `Retry-After` while the preview is still being drawn.
Mail's `message.read` shows the people, the date, the attachments,
and the text of a message (16 KiB, then a note to open it in Mail);
`conversation.read` shows its state, assignees, tags, summary, and latest
messages.

## Text for terminals, MCP, and the model

- `cld assistant` prints the result's `summary` and the view as text
  (`blocksText`). `cld assistant` and ACP clients print an open choice as a
  numbered list with a link to answer it in Cloud, because only the person in
  a signed-in browser session can answer a choice.
- MCP keeps the whole result as `structuredContent` and puts the summary and
  the view text before the JSON text.
- Forms read as their title, field labels with kinds and initial values, and
  submit label. A time names its zone, for example
  `Back by (datetime): May 1, 2027, 4:00 PM (UTC)`. The model's description adds `open form "Title" (n fields)`.
- The model receives `data` as before plus a short description of what the
  person sees (`blocksSummary`), not the view itself. Gustav does not repeat
  the view as text.

`bindView`, `validateBlocks`, `checkFormValues`, `formInput`, `blocksText`, `blocksSummary`, `untitledBlockReferences`, and `nameBlockReferences` come from
`@k2b/cloud/blocks`; the renderers `BlockTree` and, for a
dashboard tile, `WidgetBlockTree` come from `@k2b/cloud/blocks/ui`.
