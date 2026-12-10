# See what you built

You cannot see the screen. Four kinds of feedback replace the look, from the
cheapest to the most expensive. Run them in this order after every change
and fix what the cheaper one finds before you pay for the next.

| Step | Cost | Finds |
| --- | --- | --- |
| types | free with the build | wrong or missing props, an icon button without a name, two `Chip` kinds |
| the layout rule (Cloud checks source; elsewhere `checkV2Css` + JSX review) | ~1 s | `class`, `style`, spreads, `innerHTML`, stylesheets outside `Canvas`; a `Canvas` in the wrong place; a `*.port.tsx` component outside a `Canvas`, its root without `data-port`, `style` in it |
| outline (`describeV2`) | ~30 lines of text | the structure, every text, counts, hidden parts, `Problems` |
| layout (`measureV2Layout`) | a browser | lines short of the edge, double lines, a line inside one band or group, cut control labels, controls that stick out of their bar or pane, wrapped one-line texts, text off the four type roles, grips off their line, a box moved by a transform onto a fraction of a device pixel (`pixel`: centre it in layout, never with `translate: -50%`) |
| screenshot | an image per width | everything else; only when in doubt |

## The outline

`describeV2` reads the `data-k2-part` marks. One line per part, indented by
nesting, slots named (`head:`, `status:`). Words in brackets are buttons,
in parentheses chips, `@Name` an avatar. A long list shows three entries
and `… n more`. The `Problems` block names what a person would see as
wrong:

```text
Workspace (sidebar, head) primary "Neue Quelle"
  Nav "Pulse": 2 entries, current "Quellen"
  head: Bar: Tabs "Ansichten": Alle (3) ✓, Gestört (1) | ["Neue Quelle" primary]
  Pane.Split
    Pane "Quellen" width 320px–400px
      status: StatusRow "3 Quellen" · 1 gestört
      List "Quellen": 3 entries
        Row "Lackfabrik Nordhaus" / "Webhook" · 09:42 opens link
        …
    Pane "Holzwerk Brandt" detail
      head: Bar: "Holzwerk Brandt" lead | ["Bearbeiten"] ["Schließen" ghost link]
      Notice bad "Antwortet nicht": "Seit gestern, 17:20 …" ["Erneut prüfen" text]

Problems (1):
- plain <div> in Pane "Quellen" "lose": no primitive owns it; use Band, …
```

Compare your outline with the task, not only with the problems: is every
required part there (the error state, the empty state, the main action, the
phone)? At 390 px the outline says which parts are hidden and which table
columns dropped.

## In your app's tests

`@k2b/ui/v2/testing` ships the browser assertion and a static CSS check.
Install Playwright in the app for browser tests (an optional peer dependency
of `@k2b/ui`). In an existing Playwright test, after opening the page:

```ts
import { assertV2Layout, checkV2Css } from "@k2b/ui/v2/testing";
expect(checkV2Css(appCss)).toEqual([]);
for (const width of [1440, 390]) {
  await page.setViewportSize({ width, height: 900 }); await assertV2Layout(page);
}
```

`assertV2Layout(page, options?)` settles the page and throws with every
`measureV2Layout` finding and its fix, including wrappers without a box that
break spacing selectors. It accepts the same options, including `root`.
Load `v2.css` from the same origin or with CORS so the wrapper check can
read its selectors. `Canvas` drawings are excluded from measurement.

`checkV2Css(source)` reads one app stylesheet string and returns
`{ line, message }[]` (one-based lines); no browser or Cloud is needed.
Read each app CSS file in the test and pass its contents as `appCss`.
It shares Cloud’s stylesheet rule: no selector names a `k2-` class or
`data-k2-` attribute (except the `data-k2-canvas` drawing scope), and no
rule assigns a `--k2-` token. A colour-only rule on the host scope may set
`--k2-app`, `--k2-app-ink`, `--k2-amount-in` and `--k2-amount-out`, including
for each theme. Spacing overrides on that scope still fail. Comments and
quoted CSS text are ignored. It is a lexical check,
not a CSS validator, and does not inspect JSX, inline styles or wrappers
named only by app classes; review those and run the browser assertion too.
`describeV2Page(page)` still gives the outline and structural problems.

Count and read what a person sees with `visibleCount(locator)` and
`visibleTexts(locator)`: a Table keeps its phone rows beside its table and a
month keeps rows for other heights, so a raw `count()` counts parts that are
not drawn.

An app's own floating toolbar with `k2-floatbar` checks its look with
`readFloatingBars(page, parts)`: name its bars, controls, words, symbols and
filled action, then expect `top` equal to `right`, `radius` the corner
control's plus that room, words at 4.5:1 and symbols at 3:1.

Print the outline (`console.log(await describeV2Page(page))`) when you
need to see the screen. With server markup and no browser (happy-dom,
linkedom), call `describeV2(element)` from `@k2b/ui/v2` without `layout`.

## Screenshots

Ask for one only when the outline cannot answer the question: does the
drawing in a `Canvas` fit, does a long name read well, is the phone layout
what the task meant. Light mode, 1440 and 390 px. Compare it with the
recipe pictures in `images/`.
