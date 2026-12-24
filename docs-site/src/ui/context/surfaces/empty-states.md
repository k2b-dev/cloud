# Empty States

`Placeholder` explains an empty, filtered, inaccessible, loading, or failed region inside a page.
`NotFoundState` handles a whole-page dead end and can provide one route back.

The application owns the message and any recovery action.

## Use empty states

Give a section, a pane, and an empty table the same treatment. Leave the space
open, place one `Illustration` above one short sentence, and put
the next action in that sentence. Leave `surface` at its default, even when the state fills
the page. Use `variant="panel"` for a whole work area.

Choose the drawing by meaning. Use `done` for completed work and `inbox`
only for messages. The other names are `welcome`, `folder`, `calendar`,
`search`, `filter`, `preview`, `upload`, `missing`, `error`, `lock`, and
`offline`. The library also provides these drawings in `@k2b/ui/v2` for
`Empty` and `Failed`. The picture is decorative. The words must make sense
on their own.

Say everything in `description` and leave `title` out. The sentence says alone
what is the matter or what a person can do here, such as “Write the first note
here.” or “This note is not available.” Use `title` only when the state is a
whole page without a heading of its own, such as “Page not found”, and set
`titleLevel` to the heading level of the place. In Cloud, the `quiet-states`
repository check reports a `title` in an app.

Give `inlineAction` a short label and either a real `href` or an `onClick`
callback. The last `{action}` in the translated description sets the position
of the underlined words. Without a marker the action follows the sentence.
Use `busy` on a button to prevent a second click while retaining focus.

Without an `illustration` the state chooses one: from `state`, or from the
old `icon` where a call still passes one. No state shows an icon or a
coloured circle.

Use `variant="inline"` with `align="left"` in a single list or sidebar row:
one line of text without a drawing.
Keep suggestions and other dense menus to one line, without a drawing.
In a small place the drawing is 96 px wide and gives way to the words.
Do not draw an empty line of your own: the `state-motifs` repository check
reports a new one.
While it loads, a stacked placeholder keeps the room of the drawing that
follows it, so the text does not move.
Reserve `state="loading"` for an initial read.

Use `NotFoundState` when a requested page or resource cannot be shown. Display
a code such as `404` only when it accurately describes the result.

Use `state="empty"` for “Nothing here yet”, `state="no-results"` for “No
matches” after filtering, and `state="no-access"` for “You do not have access”.
Keep these states distinct so the next step is clear. They draw no box inside
`AppWorkspace`, even with `surface="paper"`. `AppOverview.EmptyState` is a plain
panel placeholder without a paper panel.

Every load error offers **Try again** through an inline action or `onRetry`.
Preserve the person's selection and filters during recovery. For tables, use
[DataTable loading](/en/ui/content/tables#presentation) placeholders at the real
row height and keep existing rows while refreshing.

## Import

```tsx
import {
  Illustration,
  NotFoundState,
  Placeholder,
} from "@k2b/ui";
```

## Properties

### Placeholder

| Property | Type | Default | Purpose |
| --- | --- | --- | --- |
| `title` | `JSX.Element` | none | Names the state. |
| `titleLevel` | `2` \| `3` \| `4` | none | Gives the title the heading level of its place. |
| `description` | `JSX.Element` | none | Explains the state or next step. Pass a string with `inlineAction`. |
| `illustration` | `JSX.Element` | state-dependent | Names the situation with a drawing above the text. `no-results` shows `search`, `no-access` shows `lock`, `error` shows `error`, and an empty place shows `welcome`. |
| `inlineAction` | `{ label, href, onNavigate?, replace?, scroll? }` or `{ label, onClick, busy? }` | none | Puts a link or button in the sentence. Omit `onRetry` when using this. |
| `icon` | `string` | none | Deprecated for a state: it only chooses the drawing that fits it. While `state="loading"` it is the icon beside the text. |
| `action` | `JSX.Element` | none | Adds a recovery or creation action. |
| `onRetry` | `() => void` | none | Appends a localized Try again button after `action` for errors. |
| `state` | `"empty" \| "no-results" \| "no-access" \| "loading" \| "error"` | `"empty"` | Selects state semantics and the drawing. |
| `variant` | `"compact" \| "inline" \| "panel"` | `"compact"` | Chooses stacked section spacing, one list row, or a larger work-area treatment. |
| `surface` | `"none" \| "paper"` | `"none"` | Adds the shared paper surface for a standalone page area. |
| `align` | `"center" \| "left"` | `"center"` | Aligns the content. |
| `class` | `string` | none | Adds classes to the root element. |

An error state uses `role="alert"`. A loading state uses `role="status"`,
`aria-live="polite"`, and `aria-busy="true"`. The loading icon stops spinning
when reduced motion is requested. Pass `state="loading"` or `state="error"` for a loading or failure message
instead of a loader or alert icon on the default empty state; the
`placeholder-states` repository check reports such a call.

### NotFoundState

| Property | Type | Default | Purpose |
| --- | --- | --- | --- |
| `title` | `string` | required | States what cannot be shown. |
| `description` | `string` | none | Adds useful context without exposing internal errors. |
| `code` | `string` | none | Displays a large status code. |
| `icon` | `string` | none | Displays an icon when no code is set. |
| `action` | `{ label: string; href: string; icon?: string }` | none | Provides one navigation path out of the dead end. |

`NotFoundState` renders a `div`, not a `main`, so the page shell retains
ownership of landmarks.

## Accessibility

Write sentences that distinguish an empty result from a failed request. Show an
empty state only after a read that succeeded: a failed read shows its error,
not a claim that nothing is there. While the same region reloads, keep the
empty state in place instead of swapping in an empty frame. Loading text should
name what is loading. The built-in recovery button says **Try again** (**Erneut versuchen** in German).
Empty, no-results, and no-access have no role or live announcement.

When an action fills the region, such as adding the first record, the
placeholder and its focused button leave. Move focus to the new content, such
as the created row, so it does not fall back to the page.

`NotFoundState` renders its title as an `h1`. Do not place another page-level
heading around it.

## Runtime

Both components render on the server. An anchor action works without
browser code; an island owns any callback-based action.

## Example

```tsx
<Placeholder
  illustration={<Illustration name="welcome" />}
  description="Here you can {action}."
  inlineAction={{ label: "write the first note", onClick: createNote }}
/>

<Placeholder state="loading" variant="panel" title="Loading notes" />

<Placeholder
  state="error"
  illustration={<Illustration name="error" />}
  description="The notes could not be loaded. {action}"
  inlineAction={{ label: "Try again", onClick: reloadNotes }}
/>

<Placeholder
  variant="inline"
  align="left"
  description="No notes yet"
/>

<NotFoundState
  code="404"
  title="Application not found"
  description="The application may have moved or access may have changed."
  action={{ label: "Back to applications", href: "/apps" }}
/>
```


## Decorative loading shapes

Use `Skeleton` from `@k2b/ui` when the surrounding surface already provides
one loading status and you need to preserve known content dimensions.
Its only prop is `class?: string`; use sizing classes for the shape. Do not
suggest a result count you do not know. `Skeleton` is decorative
(`aria-hidden`), never focusable, and creates no status or announcement.
The caller owns the accessible loading message and completion or recovery.
Its shimmer stops under reduced motion; server and client render the same shape.

```tsx
<div aria-busy="true">
  <p role="status">Loading results…</p>
  <Skeleton class="h-10 w-full" />
</div>
```

### Delay loading shapes for fast answers

Placeholders that flash for a few milliseconds on every keystroke look like
flicker. `createDelayedLoading(pending, { delay, minimum })` from `@k2b/ui`
returns an accessor that becomes true only once `pending` lasted `delay`
(200 ms by default) and then stays true for at least `minimum` (300 ms).
Until it is true, keep the previous content in place, such as the results of
the last filter, or keep the area empty at its final size. It starts false,
so the server and the first client render agree.

```tsx
const placeholder = createDelayedLoading(() => status() === "loading");

<Show when={!placeholder()} fallback={<Skeleton class="h-10 w-full" />}>
  <Results items={items()} aria-busy={status() === "loading"} />
</Show>;
```
