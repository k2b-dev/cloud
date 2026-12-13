# Getting started

`@k2b/ui/v2` gives screens from fixed parts. The parts own spacing, lines, heights and type; a screen only picks which part stands where and fills it with data. There is no `class`, `style`, `size` or `gap` to tune. v2 is provisional until the maintainer approves it: names and props may change in any release.

## Opt in

In a Cloud app, a page opts in on its `Layout`:

```tsx
<Layout ui="v2" …>
```

The layout puts the scope class `k2-ui` on the page's main area and loads `@k2b/ui/v2.css` with the app's colour. Outside Cloud, the page template puts `class="k2-ui"` on `<body>` and loads `@k2b/ui/v2.css`. A screen never sets `k2-ui` itself.

```tsx
import { Bar, List, Pane, Row, Workspace } from "@k2b/ui/v2";
```

## App tokens

The host sets app colours on its `k2-ui` scope, with a readable value for each theme. Components inherit them; a screen needs no per-chip styling.

| Token | Meaning | Without a host value |
| --- | --- | --- |
| `--k2-app` | The app's identity colour | Default blue |
| `--k2-app-ink` | Readable app ink for the current theme | The library derives the app ink |
| `--k2-amount-in` | Incoming amount text and arrow ink; a badge derives a 10% tint | `--k2-text` on `--k2-surface` |
| `--k2-amount-out` | Outgoing amount text and arrow ink; a badge derives a 10% tint | `--k2-text-2` on `--k2-n100` |

Amount inks must keep 4.5:1 on their tint and the surface in each theme. A mark keeps the same ink without a badge ground. See [Lists and tables](/en/ui/v2/lists-and-tables) for examples and tested teal and violet inks.

## How a screen comes about

The mockup becomes the product. A new or rebuilt screen is designed once as an HTML mockup and then ported without reinterpretation:

1. **Brief.** Who uses the screen for what, the three most important things ranked, the one hero, and what 390, 1024, 1440 and 1920 px show.
2. **Mockup.** Plain HTML and CSS on the real v2 tokens and fonts (load `@k2b/ui/fonts/onest.css`, `@k2b/ui/icons/tabler.css` and `@k2b/ui/v2.css`; screenshots after `document.fonts.ready`; `class="k2-ui"` on `<body>`), frames at 390, 1024, 1440 and 1920 px with real, dense data and every state, inside the app's frame. Each block that will be a part is marked with `data-v2="<Part>"`. It is published for review.
3. **The approved mockup is the specification.** It is ported 1:1: structure, density and values. Nothing is reinterpreted or improved on the way; a better idea goes back into the mockup first.
4. **Port.** The frame comes from the parts (`Workspace`, `Nav`, `Pane`, the head `Bar`). The body is a `Canvas` with the mockup's markup in `<screen>.port.tsx` and its CSS in `<screen>.port.css`, which reads the v2 tokens only and names the mockup and its version at its top. A mark that names an exported part becomes that part (`Button`, `Menu`, `Dialog`, fields, `Avatar`, `Mark`, `Chip`), which brings keyboard, focus and accessibility. A mark with a dotted role, such as `Row.Title`, only measures the mockup and stays markup. The root of each component that a port file exports carries `data-port`.
5. **Done is a side-by-side:** the mockup left, the built screen right, at 390, 1024 and 1440 px, light, in the real frame, with no visible difference. Without an approved mockup, no new or rebuilt screen is ready.
6. **Lift what repeats.** After the screen landed, a block that repeats in the ports of three or more apps becomes a part or a default of one, and those ports move onto it with screenshots before and after that are equal or explained.

A head that only says where you are (a path, a search, the main action) is left out even when a mockup draws it: the active sidebar entry shows the place.

The skill `k2b-ui` ships the mockup kit (`mockup/starter.html` with every state behind a `#hash`, `mockup/shoot.mjs` for the images at every width after the fonts loaded), the 12/10 bar with the self-review and three gold references (`references/gold.md`), and an entry for SolidJS projects outside Cloud (`SKILL.md`). A mockup is shown only when it clears the bar: next to today's version it must be visibly clearer, otherwise it is an MVP. The mockup phase needs only the package's `v2.css` and fonts. The port phase and the recipes need `@k2b/ui` 0.71.0 or later; `port/check.mjs` in the skill reports an older installed version; it searches the declaration files for the names of the frame parts and does not compile the recipes.

## Without a mockup: start from a recipe

A small change to an existing screen needs no mockup of its own. Anything else built without a mockup is a draft: it can show an idea or serve as the base for the mockup, but a new or rebuilt screen does not go ready from it. A draft starts from a recipe. A screen is a component that returns one `Workspace`. Do not compose it from scratch:

1. Find the job on a [topic page](/en/ui) and open its example. The code tab is the whole recipe file, the same file the skill `k2b-ui` ships in `packages/ui/skills/k2b-ui/recipes/`.
2. Copy the recipe, keep its structure, replace the data. Strings come from the app's message catalog; recipes write German sample text only to look like the real thing.
3. Something has no part? Use the nearest one and write `// k2b-ui gap: <what is missing>` at that place. Each topic's "Not in v2 yet" lists the known gaps.

## Check what you built

Cheapest first; stop at the first step that finds something, fix it, and run again.

```terminal Check one screen in the Cloud monorepo
$ bun packages/ui/scripts/v2-preview.ts path/to/screen.tsx --text
# types, the rule v2-app-layout-css and the describeV2 outline, without a browser
$ bun packages/ui/scripts/v2-preview.ts path/to/screen.tsx --png out
# also the layout measured at 1440 and 390 px, and a screenshot of each
$ bun scripts/check.ts v2-app-layout-css
# the rule for every screen of the repository
```

- **Types** reject wrong props, such as an icon button without `label`.
- **The rule `v2-app-layout-css`** reports `class`, `style`, spreads and stylesheets outside `Canvas`.
- **The outline** of `describeV2` lists every part with its text and ends with `Problems` when something is off.
- **The measurement** (`measureV2Layout`) checks edges, double lines and lines closer than 16 px, type roles and grips at 1440 and 390 px. It also checks that panes side by side draw the line under their heads at one height.
- **App wrappers** (`wrappers` in the measurement) names a plain element that interrupts a child or sibling spacing selector between v2 parts. Remove the wrapper, or use the v2 part for grouping. The browser outline (`describeV2Page`) reports it too. Both read the spacing selectors from the loaded v2 stylesheet, which must be readable from the same origin or with CORS. Canvas content, SSR island elements, and wrappers with their own border, background, padding or layout are outside this finding.
- **Whole pixels** (`pixel` in the measurement) names a box that a transform moves by a fraction of a device pixel, such as a bar centred with `translate: -50%` at an odd width: its frame and its words smear over two pixels. Centre such a box in layout (`left: 0; right: 0; margin: auto`). Fractions that layout makes (equal columns, `margin: auto`) do not count, because the engines paint them on whole pixels. A box that draws no frame, surface or picture (words alone stand on fractions anyway), a turn, a scale and a box in an animation are left out.

The [rules](/en/ui/v2/rules) say why each of these holds.

## For agents

The skill `k2b-ui` ships with the package and says which part to use for what. Each topic page here is also Markdown for search and `read_doc`, with the recipe's code and the generated props.
