# See what you built

## Before handoff

Fix each finding before moving on.

1. Typecheck the screen against the package's public declarations.
2. Run available repository rules and inspect the diff. Check slots, native
   controls, CSS boundaries and [port markers](mockups.md#3-port-it).
   Cloud checks include `v2-app-layout-css`, `v2-native-form-controls`
   and `v2-part-classes`.
3. Read the `describeV2` outline. Check required states and hidden parts.
4. Use `measureV2Layout` at 1440 and 390 px. Inspect lines, clipping,
   labels, controls, grips and [type roles](look.md#8-six-type-roles).
   Measurement skips `Canvas` by default. Inspect custom drawing visually.
5. For a new or rebuilt screen compare every approved frame side by side
   at 390, 1024, 1440 and 1920 px. Put the mockup on the left and the
   implementation on the right. Match data, real shell and light theme.
   Check dark mode, keyboard, and touch separately. Apply the
   [review checklist](gold.md#review-checklist). Resolve visible differences
   through the mockup approval process. Report anything unverified.

## The outline

`describeV2` reads rendered `data-k2-part` markers. Some exports provide
context, compose other parts or use a different marker name. It indents by
nesting, slots named (`head:`, `status:`). Words in brackets are buttons,
in parentheses chips, `@Name` an avatar. A long list shows three entries
and `… n more`. The `Problems` block names what a person would see as
wrong:

```text
Workspace (sidebar, head) primary "New source"
  Nav "Sources": 2 entries, current "Sources"
  head: Bar: Tabs "Views": All (3) ✓, Failing
  Pane.Split
    Pane "Sources" width 320px–400px
      status: FilterBar
      List "Sources": 3 entries
        Row "North source" / "Webhook" · 09:42 opens link
        …
    Pane "South source" detail
      head: Bar: "South source" lead | ["Edit" ghost] ["Close" ghost link]
      Notice bad "Not responding": "Since yesterday, 17:20 …" ["Check again" text]

Problems (1):
- plain <div> in Pane "Sources" "unowned": no primitive owns it; use Band, …
```

Compare your outline with the task, not only with the problems: is every
required part there (the error state, the empty state, the main action, the
phone)? At 390 px the outline says which parts are hidden and which table
columns dropped.

## In your app's tests

`@k2b/ui/v2/testing` brings the checks to a Playwright test of your app
(Playwright is an optional peer dependency of `@k2b/ui`):

```ts
import { expect, test } from "playwright/test";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";

for (const width of [1440, 390])
  test(`the sources screen at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/sources");
    expect(await describeV2Page(page)).not.toContain("Problems");
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
```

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
