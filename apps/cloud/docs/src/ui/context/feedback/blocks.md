# Notices and inline guidance

`NoticeCard` keeps an important finding visible between an ephemeral toast and a full empty or error state. `NoticeCard.Grid` arranges several findings without nested card chrome. `NoticeRow` is the row form, with an optional quiet second line and responsive actions.

`InlineGuidance` explains one local prerequisite, consequence, or recovery step without adding a card surface. Use it beside the affected control when a section or field description cannot explain the current state on its own.

## Use notices

Use `neutral` (the default) for general notes and explanations, `info` for
contextual information, `success` for a completed outcome, `warning` for
reviewable risk, and `danger` for a real failure. Set a tone only when the
notice means it; an explanation stays neutral.

Write the notice so the words carry the meaning: a specific title, then what
happened and what happens next. Color only supports the words.

Use a toast for short confirmation. Use `Placeholder` when the finding replaces an entire content region.

Use `InlineGuidance` for small state-specific copy such as why an action is disabled or what the user must configure next. Prefer hiding an irrelevant control over explaining it, and do not repeat static section or field descriptions as guidance.

## Import

```tsx
import { Button, ButtonLink, InlineGuidance, NoticeCard, NoticeRow, SplitButton } from "@k2b/ui";
```

## Composition

`NoticeCard` accepts `title`, optional `detail`, optional `meta`, `tone`,
optional `icon` and `layout`, optional `actions`, `class`, and `bodyClass`. Children render below the title and detail, for
example a list or the controls for the next step. Without a title, the
children are the whole notice. Children that render nothing, such as a `Show`
whose condition is false, add no body and no space.

To put a result where the person is, give the notice `tabIndex={-1}` and move
focus to it; screen readers read it, and it shows no focus ring because it is
not a control.

`meta` is one short fact shown as a small pill at the end of the title row,
such as a deadline (`Due 22 Nov`) or a count. It uses the tone color on a
lighter tint and wraps below the title on narrow screens. It needs a title;
keep anything longer in `detail`.

```tsx
<NoticeCard tone="warning" title="Submit your request" meta="Due 22 Nov" detail="Late requests are planned automatically." />
```

`NoticeCard.Grid` receives an `items` array and a child renderer. It selects
one, two, or three responsive columns from the item count.

A notice is calm by design: a light tint of its tone, no border, a generous
radius and padding, and no icon unless it receives one. The title is semibold in the primary text
color; detail and body use the secondary text color at the normal 14 px
reading size. Only the `meta` pill repeats the tone color. There is one
appearance for every tone and every application; do not color the text to
make a notice louder. If something needs more weight, say so in the title.

`icon` turns a notice into a compact status line directly above the form or
list it is about, such as a repair hint over an access list or a load failure
with its retry. It adds an 18 px Tabler icon on the first text line, sets the
icon and the text in the tone color, and uses the control radius with tighter
padding. A bold lead sentence in the children, such as
`<strong>No one manages access.</strong>`, takes the place of a separate
title. Use one icon per tone meaning (`ti-info-circle`, `ti-alert-triangle`,
`ti-alert-circle`) or a specific one when it names the subject, and keep the
default calm notice for findings that stand on their own.

`icon` set to `true` takes the tone's own icon, the one a dialog with the same
`tone` shows in its header, and names the tone for screen readers ("Warning: …"),
so a warning is not carried by color alone. Use it for a warning or risk next
to the control it is about, such as public access beside its link.

```tsx
<NoticeCard tone="warning" icon="ti ti-alert-triangle">
  <p><strong>No one manages access.</strong> Assign at least one person Manage access.</p>
</NoticeCard>
<NoticeCard tone="warning" icon>
  Anyone with the link sees this, also without signing in.
</NoticeCard>
```

The tint alone separates a notice from its host, so it does not read as a
second box inside a section, panel, or dialog. Place it directly in the
host's content flow instead of wrapping it in `Paper` or another card, and do
not put a notice inside another notice. Tones use the shared
`--k2b-<tone>-surface` and `--k2b-<tone>-text` tokens; dark mode uses a
lighter share of the tone surface so notices stay calm. The neutral tone is a
translucent tint that stays visible on white and muted surfaces. In
forced-colors mode a system border outlines every notice.

### Compact row with actions

Use `NoticeRow` with `detail` for a notice that changes state in place: one
icon, one short sentence, one quiet `detail`, and one or two controls. `tone="ai"`
uses the shared AI surface and accent; it carries no Cloud-specific meaning.
The row owns its responsive grid, spacing and state reserve.

```tsx
<NoticeRow
  tone="ai" icon="ti ti-shield-check"
  detail="Reads mail · daily at 8:00"
  detailTitle="Reads mail · daily at 8:00"
  actions={({ narrow }) => <>
    <Button size={narrow ? "md" : "sm"}
      variant={narrow ? "secondary" : "link"}>See everything</Button>
    <Button size={narrow ? "md" : "sm"} variant="ai">Enable</Button>
  </>}
>The proposal is ready to review.</NoticeRow>
```

Desktop rows are 64 px high, with a 2 px gap between the two lines and an
automatic action column. The full quiet text belongs in `detailTitle` when
it may truncate. `detailAction` keeps a quiet text action visible beside that
text. Below 35 rem of the row's own container, text wraps to at most two lines and actions fill an equal-width row below it. A label that does not fit its half on one line stacks the actions at full width in their order, the main action below, with at most two lines of label. The row is as
high as its own text and controls need, and with `reserve` it keeps that height
through its next states. A longer text in a later state grows it. `reserve="lines"`
keeps room for two lines of each text in every state, for a row whose text
changes without the person's click. A row that
starts by loading (`aria-busy`, no controls) does not know its content yet: it keeps
room for two title lines, two quiet lines, the control height and spacing.
Actions sit at the bottom with a buffer above them. Keep `reserve` enabled
through loading and retry. The receipt of the person's own answer sets it to
`false` and takes its content's height at once, also with stable controls, and
so does a row that is final at the first render. Its controls
follow the quiet line directly, without an empty spacer track. A row that
becomes final without the person's click keeps its reserve. For feedback that needs two quiet lines reserved on phones, pass
`detailLines={2}`. The default reserves one line.

`eyebrow` adds one quiet line above the sentence in the two-line form: what kind
of notice it is and from where (`{ label: "Approval · Grids" }`), and an
optional fact at its end (`end: "Expires in 10 min."`). The row grows by that
18 px line on desktop and on phones; keep the eyebrow in every state, so the
height never changes.

The one- or two-line form is chosen at mount; keep it stable while the state changes.
In the two-line form, supply controls only through `actions`.
Supply at most two logical controls, secondary first. The action renderer's
`narrow` follows the same container breakpoint as the layout. Existing
`line` and `card` layouts keep their markup and behaviour.

### Icon and actions in a card

`layout="card"` keeps the calm card for an icon notice instead of the compact
status line: the icon sits in the tone colour beside the title, and title,
detail, body, and actions share one text edge. Title and text keep their calm
ink. Use it when a finding stands on its own, such as a card in a
`NoticeCard.Grid`, and the icon helps to tell several cards apart at a glance.
Keep the compact status line for a notice directly above the form or list it
is about. `icon` set to `true` names the tone for screen readers here too.

`actions` holds the direct next step for the finding: one or two `Button`s or
`ButtonLink`s with `size="sm"`, in one row below the text. Offer an action only
when the notice leads straight to it, such as **Assign owners** or **Retry
now**; a notice that only informs has none. Use at most one primary action. It
takes the button variant of the tone, so it adds no colour of its own:
`primary` for `neutral` and `info`, and `success`, `warning`, or `danger` for
those tones. A second action is `secondary`. The row wraps on a narrow card,
and in a `NoticeCard.Grid` row, where the cards have one height, every card's
actions share the bottom edge. `actions` works with `meta`, `icon`, and both
layouts.

```tsx
<NoticeCard
  tone="warning"
  icon
  layout="card"
  title="Review needed"
  meta="Due Friday"
  detail="2 rows have no owner."
  actions={
    <>
      <ButtonLink variant="warning" size="sm" href="/import/owners">Assign owners</ButtonLink>
      <Button variant="secondary" size="sm" onClick={showRows}>Show rows</Button>
    </>
  }
/>
<NoticeCard
  tone="info"
  icon="ti ti-file-import"
  layout="card"
  title="Import ready"
  detail="12 rows validated."
  actions={<Button size="sm" onClick={startImport}>Start import</Button>}
/>
```

### One row with an action

`NoticeRow` is the one-line form of a notice, for a state that sits directly
above the content it is about and offers one next step, such as **Load
images** or **Retry**. It uses the same tint and `tone` values as
`NoticeCard`, with the control radius, and renders one row at least 48 px
high: an optional tile, the text, then the optional `action`, all centred.
The action never wraps below the text; the text takes the width that is
left, so keep it to one short line and truncate it on narrow screens rather
than letting the row grow. A `SplitButton` with `size="sm"` fits the row, so
related alternatives wait one click behind the main action.

`tile` adds a Tabler icon on a soft square tile at the start of the row, 32 px
(28 px on phones), for the subject the notice is about. The glyph takes
`tileColor`, a CSS colour such as a subject token, or else the tone's ink.
The tile is decorative and hidden from assistive technology; the text names
the state.

When a notice changes state in place, such as blocked, loading, and failed,
keep the same row: the height stays at 48 px, so the content below never
moves. Give the row an accessible name with `aria-label` when it is a region
of its own. Use `NoticeCard` for findings with a title and more than one line.

```tsx
<NoticeRow
  aria-label="External images"
  tile="ti ti-photo-shield"
  tileColor="var(--k2b-reference-image)"
  action={
    <SplitButton variant="secondary" size="sm" phone="sheet" onClick={load} menuLabel="More image options" items={rules}>
      Load images
    </SplitButton>
  }
>
  <p class="truncate"><strong>External images blocked</strong> · Protects against tracking</p>
</NoticeRow>
<NoticeRow tone="danger" tile="ti ti-photo-x" action={<Button variant="secondary" size="sm" onClick={load}>Retry</Button>}>
  <p role="alert"><strong>Images could not be loaded</strong></p>
</NoticeRow>
```

`InlineGuidance` accepts `children`, an optional `tone`, and an optional icon. It is borderless and has no default icon unless `loading` is true. Its tones use the shared `neutral`, `info`, `success`, `warning`, and `danger` vocabulary. Put a native link or `ButtonLink variant="text"` inside the guidance when a real next step exists.

### Inline loading and feedback

Use `loading` for a short progress message beside a control. It supplies a
spinner and a subtle text shimmer. The application owns when loading starts
and ends; the component adds no delay. Use plain text for loading messages.
A custom `icon` overrides the spinner; `icon={false}` hides it.
Reduced-motion and forced-color preferences disable both animations and retain
readable text. Other tones keep their existing appearance and explicit icons.

```tsx
<InlineGuidance loading>Loading templates…</InlineGuidance>
<InlineGuidance tone="info" icon="ti ti-info-circle">Your content stays unchanged.</InlineGuidance>
<InlineGuidance tone="success" icon="ti ti-circle-check">Template linked.</InlineGuidance>
<InlineGuidance tone="danger" icon="ti ti-alert-circle">Templates could not be loaded.</InlineGuidance>
```

### Render outside Solid

```ts
import { NOTICE_CARD_CLASSES } from "@k2b/ui";
```

Use `NOTICE_CARD_CLASSES` only when a renderer cannot mount the Solid
component, such as a custom notice renderer or an editor node view.
It exposes the same markup classes so those renderers produce the same calm
notice: a root with `data-tone`, an optional title, and a body. Normal Solid
code should render `NoticeCard` instead of assembling its internal markup.
Markdown callouts (`:::note`, `:::info`, `:::success`, `:::warning`,
`:::danger`) share the tint, title, and body classes but add a decorative type
icon and a title in the tone colour. `NoticeCard` stays calm with neutral text
and no icon unless it receives `icon`. Callout icons are inline SVG, so they print without an icon font.
`MARKDOWN_CALLOUT_CLASSES` exports the root `k2b-callout` and icon
`k2b-callout__icon` classes. Hosts with their own sanitizer must allow the
`svg` and `path` markup, including `viewBox` and `aria-hidden="true"`.
See [Markdown content](/en/ui/content/markdown#info-blocks) for the syntax,
renderer helpers, and SVG attribute contract.

## Accessibility

Notice cards add no live-region role. If a new error notice must be announced immediately, the owning application must provide the appropriate alert semantics. The tint is never the only signal: the title, the body, or the `meta` pill must name the state in words, such as **Could not save** or **Due 22 Nov**. Body text keeps the secondary text color on every tint, so it meets contrast in light and dark mode. An icon notice uses the tone's text token on its own tone surface, the same pair inline guidance and status text use; the icon is decorative and hidden from assistive technology.

Inline guidance adds `role="status"`, `aria-live="polite"`, and `aria-busy="true"`
while loading. Without loading it adds no live-region role. Explicit HTML
attributes can override these defaults. A danger tone must still name the problem in text; color is not enough. Add `role="alert"` only when a newly appearing error needs immediate announcement.

Action labels must say what happens next, such as **Retry** or **Open settings**.

## Runtime

Notice content renders on the server. Actions require browser code only when implemented as client callbacks.

## Example

```tsx
const notices = [
  { tone: "neutral", title: "Release note", detail: "Version 2.4 is available." },
  { tone: "info", title: "Import ready", detail: "Twelve records were validated." },
  { tone: "success", title: "Import complete", detail: "Twelve records were created." },
  { tone: "warning", title: "Review needed", meta: "Due Friday", detail: "Two records have no owner. They are published once someone owns them." },
  { tone: "danger", title: "Source unavailable", detail: "Retrying in the background." },
] as const;

<NoticeCard.Grid items={notices}>
  {(notice) => <NoticeCard {...notice} />}
</NoticeCard.Grid>

<InlineGuidance tone="danger">
  No delivery provider is connected.{" "}
  <ButtonLink variant="text" size="xs" href="/settings/providers">
    Open settings
  </ButtonLink>
</InlineGuidance>
```
