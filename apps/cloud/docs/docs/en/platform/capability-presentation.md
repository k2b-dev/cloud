---
title: Capability presentation
navTitle: Capability presentation
section: Platform services
order: 572
description: Write capability titles and descriptions, localize them, and word Query and Action outcomes.
tags: [capabilities, rpc, agents, mcp]
updated: 2026-12-29
---

# Capability presentation

Continue from [App capabilities](/en/docs/platform/capabilities).

### Write titles and descriptions for people

People read the title and description of a Query or Action in approvals, in
search and in the list of capabilities. A model reads the base texts too, so
write one text that serves both.

- The **title** names what is done, in at most 40 characters. No other Query or
  Action of the app has the same title.
- The **description** says in one or two sentences what is different afterward
  and what people easily miss, in at most 160 characters. A Query changes
  nothing, so its description says what the person gets.
- Formats and limits belong in the description of the input field.
- Steps over several calls belong in the Skill of the app.

The same rules hold for every language. A character is what a person counts as
one, so an umlaut or an emoji counts once.

For example, a library app lets people extend a loan:

| | Title | Description |
| --- | --- | --- |
| Good | Extend loan | Moves the return date of a borrowed book. Reservations by other people stay and can shorten the new date. |
| Bad | Loan processing | Call loan.list first, then pass loanId and an ISO 8601 date at most 28 days ahead. Returns the updated loan object. |

The bad title does not say what happens. The bad description explains a call
instead of its result: the date format and the 28 days belong to the input
field, and `loan.list` belongs in the Skill.

These limits are advice. `app.start()` does not check them, and an application
with longer texts starts and registers as before. The declaration itself accepts
a title of up to 120 characters and a description of up to 1,000.

#### List the texts of a built-in app

In the Cloud repository, this command prints every Query and Action of an app
as a Markdown table that you can paste into a pull request:

```bash
bun scripts/capability-texts.ts mail
```

The table has the title and description in English and German, the deprecated
fields that an Action still uses, and what is too long or occurs twice. Without
an app, the command lists all of them. `--count` prints only the number of
findings per app.

`bun scripts/check.ts capability-presentation` fails on the same findings. Apps
that still have some are listed in
`scripts/checks/capability-presentation.baseline`. When an app on that list has
no findings left, the check asks you to remove its entry. A missing German title
or description always fails, also for an app on the list.

[Migrate an application](/en/docs/platform/capabilities#migrate-an-application)
says what replaces the deprecated fields.

### Localize catalog presentation

The declaration's English titles, descriptions, search-tag copy, and Zod field
descriptions are its complete base presentation. Add locale-specific overlays
under `presentation` when the application ships another language:

```ts
export const inventoryCapabilities = defineCapabilities({
  protocolVersion: 2,
  presentation: {
    baseLocale: "en",
    translations: {
      de: {
        types: {
          item: { title: "Inventarartikel", description: "Ein Artikel im Inventarkatalog." },
        },
        queries: {
          "item.read": {
            title: "Inventarartikel lesen",
            description: "Liest einen sichtbaren Inventarartikel anhand seiner stabilen ID.",
            input: { id: "Stabile Inventarartikel-ID." },
          },
        },
        actions: {
          "item.rename": {
            title: "Inventarartikel umbenennen",
            description: "Benennt einen bearbeitbaren Inventarartikel um.",
            input: { itemId: "Stabile Inventarartikel-ID.", name: "Neuer Artikelname." },
          },
        },
      },
    },
  },
  // types, queries, and actions...
});
```

Translation maps use stable local IDs, stable search-tag tokens, and dotted
schema field paths such as `filters.tags[]`. Paths continue through shared
`$defs` schemas, and each path keeps its own translation. Startup rejects
unknown IDs and paths. A locale may override only the human presentation it owns; operation
IDs, tag tokens and aliases, schemas, schema hashes, safety flags, and result
data remain unchanged. Catalog requests resolve exact locale, ancestor, and
base fallback (`de-CH` → `de` → `en`) and return final localized strings, so
consumers never import another application's message keys.

People see this presentation in the Assistant's tool rows, approval cards,
and remembered approvals; in chat-code approvals; in search; and in the
capability catalog. Each surface resolves it for the reader's request locale,
together with the localized app name from the app's own `presentation`. An
entry without a translation shows its base text, so a missing locale never
hides a capability. Translate at least the title and description of every
Type, Query, Action, Command, and search tag.

Cloud's Assistant and chat presentation surfaces word every app through its
own presentation and never treat one app differently by its ID, name, or tool
name, so built-in and third-party apps read the same.

The model always receives the base presentation, and so do the tools the
[MCP server](/en/docs/platform/mcp) lists. Tool names, titles, descriptions,
and schema field descriptions are prompt text for a model: they stay
identical for every reader, while the model still answers in the reader's
language.

### Say what a Query did

The Assistant lists the steps of a turn in words. A running Query shows its
title ("Search mail"); a finished one shows what it did. Give each Query a
past form under `presentation.doneTitles`, keyed by its local ID, in the base
locale, and a `doneTitle` next to the `title` of each translation:

```ts
presentation: {
  baseLocale: "en",
  doneTitles: { "item.read": "Read inventory item" },
  translations: {
    de: { queries: { "item.read": { title: "Inventarartikel lesen", doneTitle: "Inventarartikel gelesen" } } },
  },
},
```

A past form is plain text like a title, never a template; what the Query
looked for stays on the line below the step. It comes from the same locale as
the title it stands for, so a translation with a `title` but no `doneTitle`
does not fall back to the base past form. Without a past form, the step reads
"<title> · done" in the reader's language. Startup rejects past forms for
unknown or non-Query entries. Past forms live only in the presentation, not
in the manifest: an older Cloud release ignores them and keeps the rest of
the catalog.

Action reviews and provider-authored summaries or errors are runtime output,
not registry metadata. Resolve those inside the handler from
`context.locale`, including every review `message` and detail `label`;
preserve their stable codes and structured values.

### Word Actions for people

An Action can say in its own words what it is about to do and what it did.
The Assistant's approval card, its receipts and step rows, and the approval
text of `cld assistant actions` show these sentences, in the reader's
language; the approval text adds the Action's live review message below the
sentence. They are optional: an Action without them reads as its title with
up to two labelled fields, such as "Send email · Recipients: jana@example.com".

`presentation.sentences` is deprecated and will be removed with the next major
release. Use [per-call review forms](/en/docs/platform/capabilities#describe-each-call-with-policy-and-typed-slots)
for new Actions.

Declare the base-locale sentences under `presentation.sentences`, keyed by
Action local ID, and each translation under the Action's entry in
`translations`. A third-party app uses exactly the fields Mail uses:

```ts
export const inventoryCapabilities = defineCapabilities({
  protocolVersion: 2,
  presentation: {
    baseLocale: "en",
    sentences: {
      "item.transfer": {
        approval: "Transfer {input.quantity} × {input.itemName} to {input.recipient}",
        done: "Transferred {input.quantity} × {input.itemName} to {input.recipient} on {data.transferredAt}",
        rejected: "Did not transfer {input.itemName}",
        notRun: "{input.itemName} not transferred",
      },
    },
    translations: {
      de: {
        actions: {
          "item.transfer": {
            title: "Artikel übergeben",
            description: "Übergibt einen Bestand an eine Person.",
            sentences: {
              approval: "{input.quantity} × {input.itemName} an {input.recipient} übergeben",
              done: "{input.quantity} × {input.itemName} am {data.transferredAt} an {input.recipient} übergeben",
              rejected: "{input.itemName} nicht übergeben",
              notRun: "{input.itemName} nicht übergeben",
            },
          },
        },
      },
    },
  },
  actions: {
    "item.transfer": {
      title: "Transfer item",
      description: "Transfers stock to a person.",
      input: z
        .object({
          itemName: z.string().max(200).describe("Item name."),
          quantity: z.number().int().positive().describe("Quantity."),
          recipient: z
            .object({ name: z.string().max(200).describe("Display name."), email: z.string().max(320).describe("Email address.") })
            .strict()
            .describe("Recipient."),
        })
        .strict(),
      data: z.object({ transferredAt: z.iso.datetime({ offset: true }) }).strict(),
      // destructive, openWorld, idempotency, review, run...
    },
  },
});
```

| Sentence | Shown | May read |
| --- | --- | --- |
| `approval` | Card title, running receipt, step row while the call runs or waits, approval text | `{input.*}` |
| `done` | Receipt and step row after the Action succeeded | `{input.*}`, `{data.*}` |
| `rejected` | Receipt and step row after the person rejected the call | `{input.*}` |
| `notRun` | Receipt when the turn ended before the call ran | `{input.*}` |

Each `{…}` reference names a field by its dotted schema path, like the schema
presentation maps: `{input.to}` or `{input.to[].name}` for the call input,
`{data.id}` for the Action's result data. Cloud inserts each value as plain
one-line text without control characters, line breaks, or invisible format
characters such as direction marks, and never reads it as a template. Emoji
joiners remain unchanged. A value longer than 60 characters keeps its start and its end, so a
path keeps its file name and an address its domain. Lists show three entries,
such as "jana@example.com, max@example.com, and 2 more"; an entry without a
value to show still counts toward "more". Only fields whose schema declares
`format: "date"` or `format: "date-time"` read as dates: instants in the
reader's time zone, calendar dates as the same day everywhere. Any other text
stays exactly as the call carries it, even when it looks like a date, and so
does a date field's value that is no real day, such as `2026-02-30`. Numbers
use the reader's locale, and booleans read "yes" or "no". An object reads as
its `email`, `address`, or `path` when it has one, else as its `displayName`,
`name`, `title`, or `label`: a name in the call input is not verified, so it
never stands in for the value the Action acts on.

When a referenced field has no value to show, such as an empty list or an optional
field, or the sentence would be longer than 240 characters, it falls back to
the generic wording instead of showing a gap or losing its last words. A
missing outcome sentence uses the generic state words around the approval
sentence, such as "Rejected: Send email to jana@example.com". A `done`
sentence takes the place of the Action's runtime `summary` in the receipt;
leave `done` out when the summary says more about the call. Mail uses per-call
review forms and receipts for sending, naming the subject and whether delivery
is queued or scheduled.
The generic sentence takes labels from the first clause of the localized field
descriptions, up to 40 characters, and skips identifiers, revisions, flags,
and long text; start descriptions with a short noun phrase, such as
`"Task title; required unless the template has one."`.

`app.start()` rejects a sentence that names a field the schemas do not
declare, reads `{data.*}` outside `done`, uses other braces, has more than six
placeholders or 200 characters, or belongs to a Query or an unknown Action.
The most specific locale that words an Action supplies its whole set of
sentences, so one receipt never mixes languages; translate every sentence you
declare. Cloud derives the wording from the live registry for every app alike
and saves it with the turn like the title, so history keeps its words after
an app update. Older Cloud readers ignore sentences and keep the generic
wording.

When an Action waits for approval, the model may pass an optional
`approvalReason` beside the app's input. Cloud shows it under its own label,
such as "Why: Jana asked for the offer.", removes it before review,
authorization, and execution, and never lets it replace the app's sentence.
An Action whose input declares its own `approvalReason` field keeps it.

An app that asks people to approve a capability call with the chat's approval
card, as the Assistant does for code, gets the same wording from
`getCapabilityActionWording(appId, localId, locale)` in
`@k2b/cloud/capabilities/server` and passes its `sentences` and `fields` into
the block's capability presentation. It returns `null` for an unknown app or
Action, which then reads as its title.
