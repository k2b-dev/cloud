---
title: Styling and accessibility
navTitle: Styling and accessibility
section: Frontend
order: 890
description: Apply Cloud's visual and interaction rules without forking shared primitives.
tags: [css, accessibility, themes, design, colors, selection]
updated: 2026-12-21
---

# Styling and accessibility

Use this page when composing or reviewing a Cloud screen. Start with the
[shared component guidance](/en/docs/frontend#choose-shared-components) before
adding local markup or CSS.

The ownership boundary is deliberate:

- `@k2b/ui` owns portable components, interaction behavior, component states,
  and their scoped styles.
- Cloud owns product composition, application shells, app identity, and the
  integration of shared UI into light and dark themes.
- An application owns its domain content, copy, and layout where no shared
  component contract applies.

## Build hierarchy before decoration

Cloud uses a quiet canvas and a small number of neutral work surfaces. App
identity is strongest in the rail and workspace identity; ordinary content
stays neutral and readable.

Apply these rules in order:

1. Remove decoration that does not explain structure or behavior.
2. Group with spacing, alignment, typography, and shared surfaces.
3. Use color only for identity, action, status, selection, or data.
4. Match density to the task: compact navigation, scannable data, and more
   space for forms and reading.
5. Design loading, empty, error, hover, focus, selected, disabled, mobile, and
   dark states as part of the same component contract.

Keep screens clean and flat. Put the most important value first, use one type
scale per page, and leave out data the person does not need at that moment. Do
not place a box inside a box. A flat screen lets the content carry the
hierarchy, so a person finds the value they came for without reading the
frame around it. Flatness never justifies weaker usability, contrast, or
keyboard behavior: check those again after you remove decoration.

## Tables, states, and moved paths

[DataTable](/en/ui/content/tables#presentation) is the one surface that keeps
lines: a grey head with a stronger line below it, a line under every row, and
lighter column lines, all drawn inside the cells. Rows are 44px (40px
compact), numbers align right with tabular figures, and a selected row is a
fill in the app ink without a coloured line. Do not add custom row borders or
selection fills.

Use row-height loading placeholders and distinguish empty, no results, and
no access without adding a box. Every load error offers **Try again** through
[empty-state recovery](/en/ui/surfaces/empty-states) with `state="error"` and `onRetry`;
keep the person's selection. A moved familiar path keeps working: its old URL
redirects to the new place. Do not open a hint that says where something moved.

## Group content without decorative lines

Do not use lines to group ordinary application content. This includes
`<hr>`, `divide-y`, full-width `border-t` or `border-b`, pseudo-element rules,
and inset-shadow hairlines. Making a line thinner, lighter, shorter, or more
transparent does not change its role.

Do not add these separators between list rows, cards, settings, detail
sections, menu items, form sections, metadata groups, empty states, or
pagination. The one exception belongs to the library: `DetailPanel` draws a
subtle hairline between its topics itself, so app code adds none there either
([DetailPanel](/en/ui/layout/detail-panel#one-hairline-between-topics)). Use whitespace, alignment, a quiet shared surface, or a short
semantic section label. Prefer one clear group over nested papers; do not
replace a removed line with a box or hover fill around every row.

Do not draw a line between the header, content, and footer of an app-owned
surface, such as a dialog, panel, card, or page section. Spacing and type
already show where the header ends.

App code draws no vertical or horizontal borders between workspace regions
either: not between sidebar, list, and detail, not under header rows, and not
at the edge between the app rail and the application. The regions separate
through the surfaces, spacing, and edges that `AppWorkspace`, `Panes`, and
`SettingsDialog` own. A line that app code adds between regions splits one
workbench into separate boxes and competes with the content for attention.

To verify, look at the changed screen in light and dark mode and search the
diff for `border-t`, `border-b`, `border-l`, `border-r`, `divide-`, and `<hr>`
in app-owned markup.

Boundaries are valid when they explain how a shared component operates:

- `DataTable` adds row hairlines automatically only above 8 columns.
- A compound control may separate functional parts.
- A resizable layout may expose an interactive separator.
- A shared workspace layout may mark the edge between adjacent panes or a
  drawer.
- The app bar separates its shortcuts from the ordinary apps with one group
  divider.

The shared table, control, or layout primitive owns those boundaries. App code
must not invent an exception. If content needs explicit row boundaries to be
understood, model it as tabular data and use `DataTable`.

## Keep color roles independent

Do not use one color for unrelated meanings.

- **App identity** marks the active app, workspace, and selected resource.
- **Actions** use the shared action hierarchy and focus treatment.
- **Status** uses information, success, warning, and danger semantics.
- **Data** colors distinguish domain values and remain understandable without
  color alone.

An app accent must not recolor every primary button. A red app must not make
normal navigation look destructive. Status color must not identify an app.

A selected navigation row or a row for an opened or picked object or place
uses the app's selection fill and ink. A selected tab or view tab and an
active filter chip mark where the person is or what they picked in the
same app ink, drawn as a selected edge with a light fill. Controls keep platform blue: buttons,
inputs, checkboxes, radios, switches, and focus rings, plus select and
keyboard-active options, pressed toolbar buttons, and checked cards. Link text
stays body ink; only its underline follows the app ink. Only the
one main action is a filled button; a chosen view or filter is never drawn as
one. Status keeps its status colors. [Colors and selection](/en/ui/surfaces/color)
lists every state and its primitive.

In the Cloud repository, the `selection-tokens` check rejects new platform
fills, raw `--app-accent` color mixes, the raw `--app-accent` as text ink,
border color, or focus outline, and a button whose variant switches to
`primary` when it is chosen. App ink uses `--ui-app-accent-text`, and focus
rings use the platform focus. Control and status uses belong in its allowlist
with a reason.

## Use shared components first

Import `@k2b/ui/global.css` once through the application build and render shared
components below a `.k2b-ui` scope. It includes the component styles and the
supported font and icon presets. Applications with their own assets may use the
granular `styles.css`, `fonts/onest.css`, and `icons/tabler.css` exports instead.
Do this in the third-party application's own browser bundle; do not depend on
styles or source files from a built-in app.

Choose the public component that owns the required appearance and behavior:

- Use `Button`, `ButtonLink`, `IconButton`, or `IconButtonLink` for actions and
  action links. Express hierarchy with the component's `variant` prop.
- Use `TextInput`, `Select`, `MultiSelectInput`, and the other shared input
  components for controlled fields and their validation states.
- Use `Dropdown` or `ContextMenu` for menu behavior instead of assembling a
  local trigger and popup.
- Use `AppWorkspace.SidebarItem` and its compound members for workspace
  navigation rows.
- Use `PanelDialog`, `AppWorkspace`, `Panes`, `DataTable`, and the other layout
  primitives for the geometry and interaction they document.
- Use `InlineGuidance`, `Placeholder`, `NotFoundState`, `NoticeCard`, and `StatusBadge` for their
  specific feedback and status roles.
- Use `Paper` for one neutral application-owned group when no more specific
  shared surface owns the content. It deliberately leaves padding and layout
  to the application.

For example, render a primary action as a component rather than recreating it
with a class:

```tsx
import { createSignal } from "solid-js";
import { Button, TextInput } from "@k2b/ui";

export function ProjectForm(props: { onSave: (name: string) => void }) {
  const [name, setName] = createSignal("");

  return (
    <div>
      <TextInput label="Project name" value={name()} onValueChange={setName} />
      <Button variant="primary" onClick={() => props.onSave(name())}>
        Save project
      </Button>
    </div>
  );
}
```

Do not recreate these contracts with classes such as `btn-primary`, `input`,
`sidebar-item`, or `focus-ui`. Those Cloud classes support existing product
integration; they are not an alternative component API for new controls.

Third-party applications use `Paper` rather than depending on Cloud's internal
`paper` utility. A built-in Cloud application may keep the utility for
app-owned grouping that has no more specific shared surface. Do not copy the
internal markup, selectors, or CSS of a shared component.

## Style app-owned content semantically

Inside a Cloud application, use `app-accent-text` and `app-accent-border`
sparingly for app identity. They are Cloud integration utilities, not
standalone `@k2b/ui` APIs and not general action or status colors.

`app-accent-text` uses `--ui-app-accent-text`, the app ink that meets WCAG AA
contrast on Cloud's theme and selection surfaces. `--ui-app-selected` and
`--ui-app-selected-nav` provide the app's selection fills on the main surface
and the sidebar. Cloud maps these fills to `--k2b-row-selected` and
`--k2b-app-workspace-selected`, with `--k2b-app-workspace-active` for
navigation ink. Tabs, view tabs, and active filter chips mix their selected
edge and fill from that ink; other controls and options retain their platform
colors. A segmented control looks the same in every app: its chosen value is
white, or lighter than the track in dark mode, and never tinted.

When app-owned CSS is necessary, use the semantic theme variables already
provided by the host. The host's `--ui-focus` is a complete `box-shadow`: use
`var(--ui-focus)` only as a `box-shadow` value, because the browser drops a
border, outline, background, or `color-mix()` declaration that uses it as a
color. A standalone `@k2b/ui` consumer can configure the
documented `--k2b-*` tokens on its scoped root.

Avoid fixed light backgrounds, black text, hardcoded app colors, and arbitrary
borders. They break dark mode, focus treatment, or application theming. Do not
override a shared component to make one screen look different; fix a recurring
gap in the owning primitive and update its UI context and showcase.

An application page links the application's `app.css` first and the shared
stylesheet after it. Both put their Tailwind utilities in the `utilities`
layer, so where both set the same property on one element at equal
specificity, the shared utility wins: a shared `m-0` beats the application's
own `-mt-1` (#3921). Set such a value with utilities that do not compete, such
as `mx-0 mb-0 -mt-1`. Shared UI scopes both sides of a value that a
breakpoint, container, `dark:` or motion variant changes, such as
`max-sm:grid-cols-1 sm:grid-cols-2` or `not-dark:bg-white dark:bg-zinc-900`,
so it looks the same in either stylesheet order (UI-28).

### Mix semantic colors

Applications built with the `@k2b/cloud` build or preload scripts can keep
multiple `color-mix()` declarations in one rule, including mixes that use CSS
variables or `currentColor`:

```css
.project-highlight {
  background: color-mix(in oklab, var(--k2b-action) 12%, var(--k2b-surface));
  border: 1px solid color-mix(in oklab, var(--k2b-action) 40%, var(--k2b-surface));
}
```

Shorthands, gradients, mixed-color custom properties, and `@apply` utilities
with opacity modifiers are covered too. There is no need to split them into
separate rules.

### Target Cloud's browsers

Cloud supports the browsers that Tailwind CSS v4 supports: Safari 16.4,
Chrome 111, and Firefox 128 or later, and browsers built on the same engines.
Write CSS that these browsers understand, such as `:is()`, `:where()`, `:has()`,
and `color-mix()`, without fallbacks for older browsers.

Bun writes two vendor copies beside each `:is()` rule, as `:-webkit-any()` and
`:-moz-any()`. Every supported browser reads `:is()`, so the `@k2b/cloud` build
and preload scripts remove these copies; they only cost the browser selector
matching. A copy stays in three cases:

- All arguments of `:is()` are tags, such as `:is(th, td)`. Browsers count
  the vendor copy as specific as a class, but `:is(th, td)` only as a tag, so
  removing the copy could change which rule wins.
- An argument is not one compound selector that every supported browser
  reads. Blink reads only compound selectors inside `:-webkit-any()`, and
  `:is()` drops an argument a browser cannot read, so the copies could match
  or count differently. Only types, classes, IDs, attributes, common state
  pseudo-classes, `:lang()` with one language code, and `:is()`, `:where()`
  or `:not()` of these let the copy go. A combinator, `:has()`,
  `:nth-child()`, `:dir()` or a pseudo-element keeps it.
- The vendor function stands inside a pseudo-class other than `:not()`, such
  as `:where(:is(.a, .b))`, or holds another one in its arguments. A browser
  that cannot read the vendor function drops only that argument from a
  forgiving list, not the whole rule, so the copy could match more than
  `:is()`, above all under `:not()`.

### Render Mermaid diagrams with Cloud colors

Initialize Mermaid with `mermaidConfig` from `@k2b/cloud/browser/mermaid`
instead of Mermaid's built-in themes. Pass the current theme, and render again
after a theme change:

```ts
import { mermaidConfig } from "@k2b/cloud/browser/mermaid";
import mermaid from "mermaid";

mermaid.initialize(mermaidConfig({ dark: document.documentElement.classList.contains("dark") }));
const { svg } = await mermaid.render(id, source);
```

The configuration uses Cloud's surface, border, and text colors. It keeps
`securityLevel: "strict"` and ignores diagram directives that change the
theme, colors, CSS, or security settings. Flowchart, class, state, ER, and
requirement diagrams use the dagre layout. An author can set `layout: elk` in
a diagram's front matter; the ELK layout code then loads only for that diagram.
On Safari, diagrams need Safari 17.4 or later.

## Choose surfaces deliberately

- Use one surface to group related content; do not stack papers to manufacture
  hierarchy.
- Take depth from the shared layers
  ([Layers and shadows](/en/ui/surfaces/elevation)). A shadow appears only
  where one layer lies on another: an island in the main content (a framed
  topic, a content card, a dashboard frame) casts the soft island shadow, an
  overlaying drawer or sheet casts the side or sheet shadow, and menus,
  dialogs, and toasts float with the float shadow. Lists, grids, rows,
  columns, panels, and controls are flat, and the inside of an island is flat
  too. Only the chosen value of a segmented control lies raised on its track.
  Shared components choose their layer themselves; app code never adds a
  shadow of its own (UI-30, `bun scripts/check.ts shadow-tokens`).
- Set a box off by its tint, a dot, or a symbol, never by a coloured stripe
  of 2 px or more at its start. A quote keeps its thin neutral rule of
  exactly 2 px (UI-31, `bun scripts/check.ts accent-stripes`).
- Keep one visible dialog frame. With `PanelDialog`, the header and footer stay
  fixed while `PanelDialog.Body` owns scrolling.
- Inputs are quiet wells with a clear focus state, not permanently emphasized
  cards.
- Use shared radius and spacing families. Nested frame, surface, and control
  geometry should remain visually distinct.

`AppWorkspace` is one clipped workbench. Sidebar, main, detail, and bottom
drawer are sibling regions inside that frame, not adjacent cards. Use
`AppWorkspace.Detail`, `AppWorkspace.MainPane`, `AppWorkspace.BottomDrawer`,
and `Panes` for their documented roles instead of recreating their geometry.
See [Application shells](/en/docs/frontend/application-shells).

## Keep the layout still

A Cloud screen has no layout shift: a state change never moves or resizes the
content around it. This applies to focus, hover, pressed, and selected states;
loading and async results; validation messages; unsaved-changes and save bars;
badges and counts; fonts and icons that load late; and scrollbars that appear
or disappear. Content that jumps makes a person lose their place and can turn
a click into a click on the wrong target.

- Reserve the space for a state before it appears, for example the row for a
  validation message, the size of a loading result, or the slot of a badge.
- Draw focus with an outline or an inset ring, not with a border or added
  padding. Shared components already do this; see
  [Focus rings](/en/ui/focus).
- Change the color of an existing border, never its width.
- Never fix clipping with margins or padding. Use `k2b-focus-inset` or the
  shared component that owns the clipping region.
- For scrollbars, follow [Keep dynamic scroll regions stable](#keep-dynamic-scroll-regions-stable).

To verify, decide which neighbors must stay put, then compare their bounding
boxes before and after each state change, at desktop width and at phone width.
A browser test can read them with `getBoundingClientRect()` and expect them to
be equal. When a person opens something on purpose, such as the formatting
row of a composer, the opened region may grow: test that it grows in the
intended direction and that content anchored to it follows in the same frame
instead of jumping. The test "Aa adds one row above the
field; … never move the field, a control, or the newest message" in
`packages/ui/src/chat/chat-composer.browser.test.ts` shows the pattern: it
toggles each state at 720 px and 360 px and checks that the field and every
control keep their position. While the formatting row opens, it also checks in
every frame that the newest message stays directly above the composer.

## Respond to hover without movement

Hover and focus never move, resize, or lift an element: no translate, no
scale, and no growing shadow. Paint changes are fine, such as a color, a focus
ring, or an action or affordance that the shared component reveals in space it
already reserves. Movement under the pointer makes a target harder to hit and
draws attention away from the content. This is the general form of the rule that
[cards](/en/ui/surfaces/cards) and
[file drop targets](/en/ui/input/file-drop-target) already follow.

To verify, hover and focus the element and compare its bounding box with the
resting state. Search the changed CSS for `transform`, `translate`, `scale`,
and `rotate` inside `:hover` and `:focus` rules, and for an outer `box-shadow`
inside `:hover` rules. A focus ring drawn with `box-shadow`, such as the inset
ring that [Focus rings](/en/ui/focus) describes, is paint, not movement. In
the Cloud repository, the `hover-motion` repository check rejects these
patterns in package sources, including Tailwind variants such as
`hover:shadow-sm` and `group-hover:translate-x-0.5`.

## Move with the shared motion tokens

Every duration and curve comes from the `--k2b-motion-*` and `--k2b-ease-*`
tokens of `@k2b/ui`. Set the state first and animate after it: a result never
waits for an animation. Animate transform, opacity, and color, never width,
height, padding, margin, or position. Nothing animates on first paint or on
mount, and popovers and menus close at once. Reduced motion makes all of it
instant. [Motion](/en/ui/motion) lists the tokens, their uses, and the
`motion` repository check.

## Keep dynamic scroll regions stable

Let normal page content grow with the document. When a region is already
height-constrained and may cross its overflow boundary, use
[`ScrollArea`](/en/ui/layout/scroll-area) or the scrolling part of the shared
component that owns the region. Its stable scrollbar gutter keeps text,
controls, and aligned columns from moving horizontally when a scrollbar
appears or disappears. The scrollbar itself is the shared one from `@k2b/ui`;
applications only hide a scrollbar and never style their own, see
[Scrollbars](/en/ui/layout/scroll-area#scrollbars).

Treat the content length as dynamic when it can change through:

- filters, search results, tabs, or view switches;
- disclosures, expandable sections, validation messages, or optional fields;
- pagination, incremental loading, or live updates;
- user-created, user-edited, or otherwise unbounded domain content.

The surrounding layout still owns the region's height, flex behavior, padding,
and spacing. Keep one scroll owner for each full-height region. Do not wrap
`DetailPanel.Body`, `PanelDialog.Body`, `DataTable`, `ChatTimeline`,
`VirtualFeed`, `Timeline`, or another component that already owns scrolling
in an additional `ScrollArea`. Do not use it for a horizontal-only strip or
add a bounded scroll region where the page should grow naturally.

For a long feed that loads more items at either end and must keep the reading
position, such as messages or activity, use
[`VirtualFeed`](/en/ui/content/virtual-feed) instead of a hand-made list. It
renders only the items near the visible area and keeps the visible item in
place while pages load and rows change size.
For messages in a conversation, render each item with
[`MessageRow`](/en/ui/content/message-rows), which groups messages by author,
renders safe Markdown, and keeps every row's height from the moment it mounts.
For dated items across days, such as meetings and deadlines, where duration
and free time matter, use [`Timeline`](/en/ui/content/timeline). It loads days
at both ends and keeps what the reader sees in place.

When a standalone scroll region needs to be announced, give it an appropriate
landmark and accessible name. Add a tab stop only when keyboard users would
otherwise have no focusable content through which to reach the scrollport.

## Keep controls and feedback consistent

A shared control owns its resting, hover, focus, active, selected, disabled,
loading, error, and dark treatments.

- Use `primary` for the main forward or write action and `danger` only for a
  destructive action.
- Give icon-only controls an accessible name. Add the shared tooltip when the
  visible context does not explain the action.
- Keep one continuous, visible focus indicator. Do not stack unrelated border
  and ring colors on the same edge.
- Keep focus rings whole. Shared containers that clip their content, such as
  `AppWorkspace`, `ScrollArea`, `DetailPanel`, dialogs, and `DataTable`, draw
  the rings of the controls inside them within the controls. Add
  `k2b-focus-inset` to your own element that clips focusable content with
  `overflow`. Never add padding or margins so that a ring fits. See
  [Focus rings](/en/ui/focus).
- Progressive actions follow input mode: touch keeps them visible; mouse or
  trackpad reveals them on hover, focus, or an open menu. Sidebar actions also
  show on the current row, and close controls on the selected tab. Where any
  pointer can hover, sidebar actions overlay their row's text, so touch keeps
  that reveal for them. Before input, `any-hover` supplies the default. Add
  `k2b-progressive-row` and `k2b-progressive-action` to your own rows and
  actions. Custom rest rules need the media and attribute pair from
  [Input mode](/en/ui/input-mode); mode changes only opacity, visibility, or
  pointer-events of reserved boxes. Primary-pointer queries and Tailwind hover
  variants miss a tablet's secondary mouse.
- Use `InlineGuidance` for a short local hint, action error, or loading message
  while the affected content remains visible. Use its `loading` prop for inline
  progress rather than assembling a spinner and text.
- Use `Placeholder` for a region that is empty, loading, or failed. Use
  `NotFoundState` for a whole-page dead end or missing resource.
- Use `NoticeCard` for a persistent finding and a toast for short confirmation.
  Use `StatusBadge` for a compact health or lifecycle label.

The application owns feedback copy and recovery actions. Distinguish an empty
result from a failed request, and do not replace field validation or
domain-specific states with a generic `Placeholder`.

### Choose feedback by scope

| Situation | Component |
| --- | --- |
| Invalid field value | The input's validation props |
| Local prerequisite, action error, or inline progress | [InlineGuidance](/en/ui/feedback/blocks) |
| Empty, loading, or failed content region | [`Placeholder`](/en/ui/surfaces/empty-states) |
| Persistent finding that needs emphasis | [NoticeCard](/en/ui/feedback/blocks) |
| Compact health or lifecycle label | [StatusBadge](/en/ui/feedback/badges) |
| Brief confirmation after an action | [Toast](/en/ui/feedback/toast) |

Keep static descriptions and metadata as ordinary text. Button loading belongs
on the button; progress with a known completion percentage belongs in a progress
indicator. Keep retry actions beside the feedback and preserve existing content
when a refresh fails.

## Treat phones as first-class

Design and verify every screen at phone width with touch, in WebKit as well as
Chromium. A phone is a full Cloud client, not a fallback, and Safari and most
iOS browsers run WebKit, so a screen checked only in a desktop Chromium is not
checked.

Use `Layout`, `AppWorkspace`, dialogs, and shared sidebars for responsive
geometry. Content must not depend on pointer hover. Dialogs must fit the
viewport and keep their primary actions reachable.

A phone layout is a composed state, not a squeezed desktop layout. Move
navigation and details into their shared mobile behavior, keep touch targets
usable, and contain table overflow inside the table region. A standalone page
shows its one card flat on phones; see
[Layout and navigation](/en/docs/frontend/layout-and-navigation#show-the-pages-one-card-flat-on-phones).

To verify, run the browser tests in both engines as described in
[Test in Chromium and WebKit](/en/docs/contributing/testing#test-in-chromium-and-webkit),
and check the primary flow at phone width with touch input.

## Preserve keyboard and screen reader access

- Use native buttons for actions and anchors for navigation.
- Give icon-only controls an accessible name.
- Keep a visible focus state.
- Do not use color as the only status signal.
- Associate labels, descriptions, and errors with inputs.
- Keep heading order and landmarks meaningful.
- Return focus when a dialog closes. Shared overlays return it with a ring
  only when the keyboard opened or worked them; see
  [Focus rings](/en/ui/focus#focus-after-an-overlay-closes).
- Announce async changes when they are not otherwise visible.

Use the interaction behavior provided by the component that owns it. For
example, `Panes` owns its resize interaction and `AppWorkspace.NavTree` owns
tree keyboard navigation. `NavTree.Item` only forwards optional native drag
events; an application using them still owns the drag payload, permission
checks, drop behavior, mutation, and an equivalent keyboard path.

`InlineGuidance loading` supplies status, live-region, and busy semantics. Avoid
adding another live region around the same message. A `danger` tone alone does
not announce an error: add `role="alert"` when a newly appearing action error
needs immediate attention. Do not announce every historical error as an alert
when a list renders. Keep field errors associated with their inputs.

On a Cloud page, the OS reduced-motion setting or `data-k2b-motion="reduced"`
on `<html>` makes CSS transitions, animations, and scrolling inside `.k2b-ui`
instant and stops the animation of view transitions. With the OS setting,
enhanced navigation starts no view transition at all, so the address changes
at once. Color may still change, movement does not. A delay that only keeps a fast request from flashing a loading indicator
must keep its wait under reduced motion. Motion that your code drives, such as a smooth `scrollIntoView()` or
`element.animate()`, checks `prefersReducedMotion()` from `@k2b/ui`; see
[Motion](/en/ui/motion).

Do not add `aria-grabbed` as a substitute for keyboard-operable movement and
clear announcements.

## Follow the person's theme

People choose **Light**, **Dark**, or **Automatic**. Automatic is the default
and follows the device's appearance. Cloud sets the `<html>` class to the
resolved `light` or `dark` before the first paint. Browser code reads that
class and observes class changes to follow live updates.

On the server, `readThemeFromCookieHeader()` from `@k2b/cloud/shared` returns
the resolved theme. For Automatic, it is only a best-effort hint: the head
script reports the device's scheme in the `color-scheme` cookie on each page
load and on each change, so the value can be stale when the device switched
while no Cloud page was open, and it is `light` before the first report.
`readThemePreferenceFromCookieHeader()` returns the choice itself: `light`,
`dark`, or `system`. When server-rendered markup depends on the theme, read
the preference: for `system`, render both variants and let the `<html>` class
show one, or decide in the browser. When server work such as rendering a chart
must match exactly, send the `<html>` class with the request. Set `page.theme`
to fix a public display to one theme. Never read `prefers-color-scheme` in
application CSS.

## Verify both themes and interaction modes

Review every changed surface in light and dark mode. Check resting, hover,
focus, active, selected, disabled, loading, empty, and error states.

Use automated accessibility checks as a baseline, then complete the keyboard
flow manually. Test touch behavior when actions use progressive disclosure.
The [Frontend testing](/en/docs/frontend/testing) guide lists the full
verification pass.

## Review a changed screen

Before accepting a component or screen, verify:

- [The layout stays still](#keep-the-layout-still): focus, hover, loading,
  async results, validation, save bars, and badges move or resize nothing.
- [Hover and focus never move, resize, or lift](#respond-to-hover-without-movement)
  an element; they change only paint.
- [Motion uses the shared tokens](#move-with-the-shared-motion-tokens),
  animates no layout property, and is instant under reduced motion.
- Hierarchy works without decorative color or separator lines.
- Lists, settings, forms, details, and pagination use spacing or shared
  surfaces instead of `<hr>`, `divide-y`, or app-owned hairlines.
- [App code draws no lines](#group-content-without-decorative-lines) between
  header, content, and footer, or between workspace regions.
- [App-owned in-flow surfaces take depth](#choose-surfaces-deliberately) from
  the shared surface; app code adds no outer shadow, nested border, or box
  inside a box.
- [The screen is clean and flat](#build-hierarchy-before-decoration): the most
  important value comes first, and data the person does not need is left out.
- The closest shared primitive owns geometry and interaction behavior.
- App identity, action, status, selection, and data colors remain independent.
- App-owned CSS uses semantic host tokens and does not copy a shared component.
- Hover, focus, active, selected, disabled, loading, empty, and error states
  are covered.
- [Every action answers at once](/en/docs/frontend/forms-prompts-and-feedback#show-mutation-state)
  with an optimistic update or a pending state on the acted element, and
  offers Undo only where the server can reverse it.
- Progressive disclosure works with pointer, keyboard, and touch.
- Height-constrained dynamic content keeps a stable width as overflow changes.
- Desktop and mobile layouts avoid page-level overflow.
- [Phone width works with touch](#treat-phones-as-first-class) in WebKit and
  Chromium.
- Light and dark modes preserve the same hierarchy.
- Icon-only actions have accessible names and useful focus treatment.

## Show Cloud account avatars

Import `CloudAvatar` from `@k2b/cloud/account/ui` for Cloud account identity.
Pass the visible `username`, `userId`, and `avatarHash`. A person's picture, a
photo or a built avatar, comes from the account avatar endpoint with the hash
as a revision; while a person shows initials, `avatarHash` is `null` and the
avatar draws the initials. See [Profile pictures](/en/docs/identity/profile-pictures).

`kind` defaults to `"user"` and renders a circle. `"service_account"` renders a
square with the account's photo or robot from the same endpoint, also without a
hash; its robot icon shows only while the image cannot load. `"system"` renders
a square automation icon. Cloud owns this mapping; callers do not pass `shape`,
`icon`, `name`, or `src`.

```tsx
import { CloudAvatar } from "@k2b/cloud/account/ui";

<CloudAvatar username="Jana Berger" userId={user.id} avatarHash={user.avatarHash} size="sm" />
<CloudAvatar username="Stock bot" userId={agent.id} kind="service_account" size="sm" />
```

```ts
type CloudAvatarKind = "user" | "service_account" | "system";
type CloudAvatarProps = Omit<AvatarProps, "name" | "src" | "shape" | "icon"> & {
  username: string; userId?: string | null; avatarHash?: string | null; kind?: CloudAvatarKind;
};
```

Other presentation props follow [`Avatar`](/en/ui/surfaces/cards). For an
[`AvatarStack`](/en/ui/surfaces/avatar-stack) person, `cloudAvatarSource(userId,
avatarHash)` from the same account UI entry point supplies a person's picture
URL, or `undefined` when either value is absent; `cloudAvatarImage({ kind,
userId, avatarHash })` also covers service accounts.
