# @k2b/ui

Over 100 SolidJS components and growing, for forms, content, and application
layouts. Includes scoped, precompiled CSS, configurable design tokens, and
separate browser and server builds.

[Documentation and live examples](https://cloud.k2b.dev/en/ui)

The library is developed in the [k2b monorepo](https://github.com/k2b-dev/cloud).

## Installation

In an existing SolidJS project:

```bash
bun add @k2b/ui 'solid-js@^1.9.10' @k2b/ssr
```

`solid-js` and `@k2b/ssr` are required peers. If you pin a UI version, use
the SSR range in that version's `peerDependencies`. Update UI and SSR together.

## Quick Start

Import the stylesheet once and wrap your components in `.k2b-ui`:

```tsx
import { createSignal } from "solid-js";
import { Button, TextInput } from "@k2b/ui";
import "@k2b/ui/global.css";

export default function App() {
  const [name, setName] = createSignal("");
  const [savedName, setSavedName] = createSignal("");

  return (
    <form
      class="k2b-ui"
      onSubmit={(event) => {
        event.preventDefault();
        setSavedName(name().trim());
      }}
    >
      <TextInput label="Project name" value={name} onValueChange={setName} required />
      <Button type="submit" variant="primary" disabled={!name().trim()}>
        Save
      </Button>
      <p role="status">{savedName() && `Saved: ${savedName()}`}</p>
    </form>
  );
}
```

Value fields share `label`, `description`, `error`, `required`, and `disabled`
props. Use `value` and `onValueChange` for controlled edits; `onValueCommit`
reports a completed edit, such as leaving a text field or confirming a picker.
See the [TextInput guide](https://cloud.k2b.dev/en/ui/input/text) for details.

## Components

| Area | Examples |
| --- | --- |
| Actions | Buttons, menus, tabs, toolbars |
| Inputs | Text fields, selectors, date pickers, file inputs |
| Layout | Panels, settings, split panes, floating windows, TableOfContents, watchAppHostWidth |
| Surfaces | Cards, avatars, badges, empty states |
| Feedback | Dialogs, prompts, tooltips, toasts, screen-reader announcements |
| Content | Tables, charts, calendars, Markdown, file previews, MapView, Kbd, LabelChip, Steps, message rows, ReactionBar |
| Chat | Timeline, messages, composer, context usage |
| Widgets | Dashboard summaries, lists, statistics |
| Formatting | Numbers, currencies, dates, durations |

Browse the [component catalog](https://cloud.k2b.dev/en/ui) for APIs and
interactive examples.

## Styling

`global.css` includes component styles, the Onest and Geist Mono fonts, and Tabler icons.
To choose the assets yourself, replace it with these individual imports:

```ts
import "@k2b/ui/styles.css";
import "@k2b/ui/fonts/onest.css";  // Optional font preset, or fonts/plex.css
import "@k2b/ui/icons/tabler.css"; // Icon preset used by built-in controls
```

The icon font consists of about fifty files, and a browser loads only those
whose icons a page shows. Keep them as files: a bundler that writes small fonts
into the stylesheet makes every page load the whole icon font. With Bun, name
them as external and copy them next to the built stylesheet:

```ts
import { cp, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";

await Bun.build({
  entrypoints: ["src/styles.css"],
  outdir: "dist",
  external: ["./tabler-icons-*.woff2"],
});

const icons = dirname(Bun.resolveSync("@k2b/ui/icons/tabler.css", import.meta.dir));
for (const file of await readdir(icons)) {
  if (/^tabler-icons-.*\.woff2$/.test(file)) await cp(join(icons, file), join("dist", file));
}
```

`tabler-icons-complete.woff2` is the complete font. A browser asks for it only
when one of the other files is missing. This happens to a page that stays open
while you publish a new version of your site, so keep the name of this file.
Because the name never changes, serve this file with `Cache-Control: no-cache`,
also when browsers may keep other files of the folder for good. Send an `ETag`
or `Last-Modified` with it and answer an unchanged file with 304, as most servers
do, or a browser downloads the whole font again each time. A browser that
keeps an old copy shows an empty place for every newer icon. The names of the
other icon files contain a hash of their content, so browsers may keep those.

The stylesheet itself contains a small `data:` font that keeps the place of an
icon empty until its file is there. If your page has a content security policy,
allow `data:` in `font-src`.

Styles stay inside `.k2b-ui` without resetting the page's global styles.
Customize fonts and colors through CSS variables on that scope. For dark mode,
set `data-theme="dark"` on the scope.

See [Theme and styles](https://cloud.k2b.dev/en/ui/surfaces/utilities) for
configuration and accessible color choices.

For a page written in plain HTML, `@k2b/ui/base.css` is a classless
stylesheet with the same tokens: semantic elements look like the components in
light and dark, without classes or JavaScript. See the
[Base stylesheet](https://cloud.k2b.dev/en/ui/surfaces/base-stylesheet) guide.

## HTML and Web Components

For an HTML page, copy `dist/elements.css`, `dist/elements.js` and the
`dist/tabler-*.woff2` icon fonts to the
same public directory as the page. These files include the runtime, icons and
component styles. The browser needs no build step. Keep these files at the
same package version. Preserve the licenses in `dist/licenses` when redistributing.

```html
<!doctype html>
<html lang="en" class="k2-ui">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="stylesheet" href="./elements.css">
    <script defer src="./elements.js"></script>
    <title>New delivery</title>
  </head>
  <body>
    <form class="k2-page" data-narrow method="post">
      <label class="k2-field">Item<input class="k2-input" name="item" required></label>
      <k2-select label="Warehouse" name="site" required>
        <option value="north" selected>North</option>
        <option value="south">South</option>
      </k2-select>
      <k2-date-input name="day" label="Delivery date"></k2-date-input>
      <k2-markdown-editor name="note" label="Notes"></k2-markdown-editor>
      <div class="k2-inline" data-wrap>
        <button class="k2-btn" data-variant="primary">Save</button>
        <button class="k2-btn" type="reset">Reset</button>
      </div>
    </form>
  </body>
</html>
```

Set `class="k2-ui dark"` on `html` for dark mode. Set `lang` to the page
language. Load `@k2b/ui/html.css` alone for native HTML without interactive
elements. The classless `base.css` remains available separately.

With a bundler, import `@k2b/ui/elements.css` and call
`import { registerElements } from "@k2b/ui/elements"` followed by
`const ui = registerElements()` in the browser. The module has no registration
side effects on the server. Registration is idempotent. The classic script
registers automatically and exposes `window.ui` if the name is free.

### HTML classes

- Use `k2-page` with optional `data-narrow`, `k2-section`, `k2-grid`,
  `k2-inline` with optional `data-wrap`, `k2-stats` and `k2-stat` to lay out content.
- Use `k2-field` on a label, `k2-input` on an input, textarea or select,
  `k2-error` for an error and `k2-muted` for secondary text.
  Connect error text with `aria-describedby` and set `aria-invalid`.
- `k2-btn` defaults to secondary. Set `data-variant` to `primary`, `ghost`
  or `text`. Add `data-danger` for destructive actions.
- Use `k2-badge` on a span or `k2-notice` on a paragraph. Set `data-tone`
  to `ok`, `warn`, `bad` or `info`.
- Wrap a `table.k2-table` in `div.k2-scroll-x` and use `k2-num` for numbers.

### Elements

Each field uses `name`, `label`, `required`, `disabled` and form reset.
Supply a starting `value` or set the element's `.value`. Read values with
`new FormData(form)` after the elements mount. Listen for `input` or `change`
on the host and check that `event.target` is the host. A committed value is available as `event.detail`. Render the
children with the initial markup. To change the child definitions later,
replace the element. Keep form processing and validation on the server.

| Element | Input and behavior |
| --- | --- |
| `k2-select` | Add `option` children. `multiple` uses an array and submits repeated names. Read them with `FormData.getAll`. |
| `k2-combobox` | Searches local options and accepts free text. |
| `k2-date-input`, `k2-date-time-input` | Calendar day or local date and time, such as `2026-12-15` or `2026-12-15T09:30`. `time-zone` supplies the reference zone for relative dates. With only a day or only a time, the form is not sent and the field asks for the other part. |
| `k2-money` | Localized number with `currency` (default `EUR`). The submitted value uses a decimal point. |
| `k2-markdown-editor` | Markdown text or a `value` attribute. The UI editor owns the toolbar and selection. |
| `k2-file-drop` | `accept`, `single` and `max-size` in bytes. Read `.files` or listen for `reject`. Use multipart encoding for native uploads. |
| `k2-chart` | Set `.data` to an array of `{ label, value }` points, or use a JSON `data` attribute. `kind` accepts `bar`, `donut` or `line`. |
| `k2-menu` | Set `label` and provide buttons or links. Listen for `select` for the item's value or text. |
| `k2-tabs` | Each `section` uses its `title` as the tab name. `value` selects the initial section by ID. |
| `k2-disclosure` | Set `label` and optionally `open`. Listen for `toggle`. |
| `k2-copy` | Set `value` to the text to copy and put the button label inside. A blocked clipboard leaves the text selected for manual copying. |
| `k2-dialog` | Set `title`, supply content and optionally a `slot="footer"` action. Call `showModal()` or `close(value)` and listen for `close`. |

`ui.confirm("Remove?", { description: "This clears the list.", danger: true })`
returns a promise for a boolean. `ui.prompt("Name", { required: true })`
resolves to a string or `null` on cancel. Call `ui.toast("Saved", { status: "ok" })`
for feedback and `ui.dismiss(id)` with the returned ID to close it early.

### Search and sort a complete table

```html
<k2-table searchable sortable>
  <table>
    <thead><tr><th>Item</th><th data-type="number">Amount</th></tr></thead>
    <tbody>
      <tr><td>Stool</td><td data-sort="12.5">€12.50</td></tr>
      <tr><td>Chair</td><td data-sort="30">€30.00</td></tr>
    </tbody>
  </table>
</k2-table>
```

Search matches every term across cell text. Sorting cycles through ascending,
descending and source order. Empty values stay last. Use `time datetime` for
ISO dates and `data-sort="off"` on an action header. The element indexes the
initial rows and moves the original nodes. Supply one header row and one
body with matching columns and no spans. Other tables retain their HTML.
For paging, remote search or changing rows, keep the query in the application.

## v2 (provisional)

`@k2b/ui/v2` is the next generation of the library, built beside v1. It is
**provisional until the maintainer approves it**: names, props, and styles may
change in any release until then.

```ts
import "@k2b/ui/v2.css";
import { typeRoles } from "@k2b/ui/v2";
```

- Styles stay inside `.k2-ui`, with classes named `k2-*` and custom
  properties named `--k2-*`. A page can load `styles.css` (v1, `.k2b-ui`) and
  `v2.css` side by side.
- Text uses four roles: meta 12/16, row 13/20, body 14/20, and lead 18/24,
  with the weights 400, 500, and 600.
- There is one hairline. Radii belong to controls, marks, and overlays;
  structure is square.
- Text starts 20 px from the column edge (16 px below 768 px), or 24 px
  further in after an icon.
- For dark mode, put `.k2-ui` inside `.dark`, or add `.dark` or
  `data-theme="dark"` to the scope. A scope with `data-theme="light"` stays
  light inside a dark page.

Primitives own spacing, lines, and type. They take no `class`, `style`,
`size`, or `gap`, and an application adds no layout CSS of its own; free
drawing belongs in `Canvas`. See
[UI v2 rules](https://cloud.k2b.dev/en/ui/v2/rules).

Before you add or change a part, ask whether an application can build the
approved screen with it and without CSS of its own. If not, change the part. Do
not add an exception list, a wrapper or a second part for the same need.

What a list has open belongs in the address. Render `Pane detail` only while
the address names an entry, and give its `back` an `href` to the list without
that entry, so reload, back, and forward show the same page. On the phone the
detail is the page and `back` its way to the list. A detail that closes in
place returns the focus to the row that opened it.

### Agent skill

The package ships the `k2b-ui` agent skill in `skills/k2b-ui`, in the same
version as the primitives: a short entry, and references for which
primitive to use for what, the rules, the mockup and port workflow,
recipes with code and pictures, and the check messages with their fixes.
The recipes compile from 0.71.0. A Cloud application uses the `cloud-ui`
skill of Cloud instead and links nothing from here. A project without
Cloud links `k2b-ui` into the skill folder of its agent, for example:

```bash
ln -s ../../node_modules/@k2b/ui/skills/k2b-ui .claude/skills/k2b-ui
```

## Documentation

- [Getting started and SSR setup](https://cloud.k2b.dev/en/ui/getting-started)
- [Component reference and live examples](https://cloud.k2b.dev/en/ui)
- [Locale, formatting, and SSR consistency](https://cloud.k2b.dev/en/ui/content/intl)

## Background

Originally developed as the component library for `@k2b/cloud`, `@k2b/ui` is
now an independent, application-agnostic SolidJS library. It has no dependency
on Cloud services, routes, or application state.

## License

AGPL-3.0-or-later. See [LICENSE](https://github.com/k2b-dev/cloud/blob/main/packages/ui/LICENSE).

Bundled Onest, Geist Mono and IBM Plex fonts use the SIL Open Font License; Tabler Icons and the
emoji names and keywords from Emojibase use the MIT license. Their complete
notices ship in `dist/licenses`.
