---
title: Dashboard widgets
navTitle: Dashboard widgets
section: Platform services
order: 570
description: Show a capability Query's answer view on the shared Cloud dashboard.
tags: [dashboard, widgets, capabilities, authorization]
updated: 2026-12-02
---

# Dashboard widgets

A widget shows a compact, current answer from an application on the shared
dashboard. Declare `widget` on a normal capability Query and return an
[answer view](/en/docs/platform/capability-views). The same Query remains
callable through the normal capability API.

## Declare a widget Query

```ts
import { ok } from "@k2b/stdlib";
import { defineCapabilities } from "@k2b/cloud/contracts";
import { z } from "zod";

export const capabilities = defineCapabilities({
  protocolVersion: 2,
  queries: {
    stock: {
      title: "Stock",
      description: "Low-stock items across all warehouses.",
      input: z.object({
        urgent: z.boolean().default(false).describe("Show only urgent items."),
      }).strict(),
      data: z.object({ count: z.number() }),
      openWorld: false,
      widget: {
        sizes: ["small", "medium"],
        defaultSize: "medium",
        suggest: true,
        settings: { urgent: { label: "Only urgent items" } },
      },
      run: async ({ urgent }, context) => {
        // Read authorized stock for context.actor; urgent narrows the answer.
        const count = 3;
        return ok({
          data: { count },
          summary: "3 items need attention",
          view: { version: 1, blocks: [{ kind: "Text", text: "3 items need attention" }] },
        });
      },
    },
  },
});
```

A widget Query is app-wide: it has no `target` and cannot be `appOnly`.
Its input is a strict Zod object. Every field must be optional or have a
default, so a newly added tile works without settings. Actions cannot declare
widgets.

| Field | Meaning |
| --- | --- |
| `sizes` | One or more distinct sizes: `small`, `medium`, `large`. |
| `defaultSize` | Starting size, one of `sizes`; defaults to the largest offered size. |
| `suggest` | Offer first in the gallery and on the default board; defaults to false. |
| `settings` | Labels for every input field, at most four, in the app's base locale. |

Suggest widgets that are useful without setup and rarely have nothing to
show. Each saved tile has its own size and settings; widgets with settings
can appear more than once.

## Declare settings

The top-level input fields and `widget.settings` keys must match exactly.
Names must not be Object.prototype members such as `constructor`.
Cloud derives the control from the compiled input schema:

| Shape | Input | Presentation |
| --- | --- | --- |
| Choice | String enum | `label` and `options: { value: "Label" }` for every enum value, without extra values |
| Toggle | Boolean | `label` |
| Text | String with an explicit `maxLength` of at most 200 | `label`, optional `placeholder` |
| Resource | String named in the Query's `inputRefs` | `label`; Cloud uses the qualified resource type |

Numbers, arrays, nested objects and unions are not settings. Declare optional
or defaulted resource fields in `inputRefs` just as for other Queries;
widget Queries allow these fields to be absent. Cloud validates a selected
resource through the normal capability reference checks. Its name is never
authorization.

For example, `spaceId: z.string().optional().describe("Space to show.")`
with `inputRefs: { spaceId: "space" }` and
`widget.settings: { spaceId: { label: "Space" } }` offers a resource picker
for the app's `space` Type.

Translate Query titles and descriptions through capability presentation.
Setting translations live under
`presentation.translations.<locale>.queries.<query>.widget.settings.<field>`:
`label`, `options.<value>` and `placeholder`. They inherit the app's base
locale. Built-in apps translate every setting label and choice label into
each shipped locale.

## Answer for the tile size

The Query receives the fitted size as `context.widget?.size`. It is present
when the dashboard invokes the Query; other callers need not supply it.
Use it to choose a bounded amount of information before returning the view.

The dashboard binds the view to the result's `data`, checks it for the
`widget` place, and renders only that bound view. Raw `data` never reaches
the tile. The trimmed `summary`, capped at 80 characters, supplies the
headline under the dashboard greeting.

The result may also carry `widget: { title?, icon?, note? }`, for the tile alone:
`title` (at most 80 characters) replaces the Query's title in the tile's head,
`icon` (a Tabler class such as `ti ti-cloud-rain`) the application's icon there,
and `note` (at most 120) stands as one quiet line above the view, or under the
`Status` the view opens with. The tile
opens the result's first `open` link, otherwise the application. Return
`widget` whenever the Query is called; every caller but a tile gets the result
without it.

```ts
return ok({
  data: { count },
  widget: { note: "2 warehouses" },
  links: [{ rel: "open", href: "/app/inventory/low" }],
  view: { version: 1, blocks: [{ kind: "Text", text: "3 items need attention" }] },
});
```

| Size | Nodes in the whole view | Rows in the whole view | Table columns | Form fields |
| --- | --- | --- | --- | --- |
| `small` | 6 | 3 | 2 | 2 |
| `medium` | 8 | 3 | 4 | 3 |
| `large` | 16 | 8 | 6 | 6 |

Rows count Table rows, Cards items and List items across all sections. Blocks stand one
after another in a tile. Links follow the result place's rules: app routes,
Cloud resource links and HTTPS links. A tile can include one
[form](/en/docs/platform/capability-views#forms) within its field budget.
Live updates pause while a field has focus, the person has unsaved changes, a
submission or confirmation is pending, or its outcome is unclear. The next view
replaces the tile. The form belongs to the settings the widget was asked with:
when the person applies other settings, the dashboard asks before it discards an
entry and removes the old form at once.
Choice, Draft, Button, page Forms and `Cards.choose` are forbidden. Exceeding any
limit fails with `blocks_limit`; Cloud never silently shortens an answer.

A result without a view or with no blocks shows the existing empty state.
An invalid view or failed call shows the existing failure state.

### Choose a block

Use Text for a sentence, Detail or Stats for facts, and a short Table or Cards
list for items. Choose the amount of information for the tile's size rather
than relying on scrolling. See [Capability views](/en/docs/platform/capability-views)
for the block fields and binding rules.

## Board and gallery

Each person has one board with their chosen widgets, sizes and settings. The
gallery offers the widgets they may use, with suggested widgets first.
Arranging the dashboard saves the board to their account; cancelling restores
the previous board. A stopped app keeps its saved tiles so they return when
the app becomes available again.

## Access

The gallery and dashboard discover widgets only from apps the person may
use. Every invocation runs as that person through normal capability dispatch,
with current app access, input reference and application permission checks.
The Query must still authorize its own reads. Locale travels with the call
as normal capability metadata.

## Loading, timeouts and failures

Core runs at most eight widget calls at once, each with an eight-second
budget. Answers stream into their tiles as they finish. The server render
keeps answers received within its own render budget; the browser asks for
the remaining tiles. Loading, slow, timeout, forbidden and failure states
stay local to each tile.

## Read widgets from a browser

Use `streamWidgets()` from `@k2b/cloud/browser/widgets` with
`requests: [{ id, key, size?, settings? }]`, `signal`, `locale` and `onLine`.
It posts board entries to `POST /api/widgets/v1`. Each entry has a unique ID;
its key is `<appId>/<queryLocalId>`. Resource settings use `{ type, id }`
references; Core sends their IDs to the Query's string input fields.
Boards contain at most 100 entries and must fit the existing
`WIDGET_REQUEST_MAX_BYTES` stream budget. Saving refuses a board that could
not be sent in one request, including JSON escaping and UTF-8 bytes.

The NDJSON stream starts with `start`, yields one `widget` line per entry as
it finishes, and ends with `done`. Successful capability entries carry
`widget.view`, with `widget.blocks` that ask a page opened before views to
reload; older handlers carry `widget.blocks` alone. A widget line also
names its entry `id`, key, status and elapsed time. Aborting stops calls still
in progress. GET remains available for calls without entry settings.

## Read widgets during a server render

Use `loadWidgetsWithin()` from `@k2b/cloud/server/widgets-within` with the
person's cookie or authorization, the same board requests, and an explicit
positive `budgetMs` derived from measured response times. It returns
`{ answered, pending }`: answers indexed by entry ID and requests still owed.
When the budget ends it stops reading, which cancels calls still running.

Render the answers immediately and keep pending tiles at their final size
in the loading state. Pass the same answers to the island, then ask for only
the pending entries with `streamWidgets()`. App, mandate, workload and
in-process authorities are refused on this person-only path.

## Older widget handlers

Existing `defineApp({ widgets: [...] })` declarations and widget handlers
still work alongside capability widgets. They keep their shared widget
blocks, settings and invocation authorization. They will be removed in the
next breaking release; new widgets should declare a capability Query.

A Query with the same app and local ID replaces the older handler in the
catalog, preserving saved tile identities during migration.
