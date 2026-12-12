---
name: k2b-ui
description: >
  Build screens with @k2b/ui/v2 in a SolidJS project: from an approved HTML
  mockup that is ported 1:1, or from recipes for a small change or a draft.
  Use this skill whenever code imports from @k2b/ui/v2 or a task asks for a
  new or rebuilt screen on @k2b/ui: mockups, ports, frames, lists, tables,
  records, forms, states. It routes to the references, recipes, pictures,
  and tools that ship in the package.
---

# Build screens with @k2b/ui v2

The words MUST, MUST NOT, SHOULD, and MAY have the meaning of RFC 2119.

## 1. Scope

- This skill ships in the package, at `node_modules/@k2b/ui/skills/k2b-ui/`. All paths below start there.
- The files describe the version that they ship with. The agent MUST read them from the installed package.
- `@k2b/ui/v2` is provisional. The agent MUST check a name or prop against the installed types before use.
- The port and the recipes need `@k2b/ui` 0.71.0 or later. `node port/check.mjs`, run in the project folder, reports an older version and missing frame parts. The mockup needs only the stylesheets.
- For a Cloud application, the `cloud-ui` skill is the entry. It adds the rules of the Cloud host.
- For names, workflows, and data of the domain, the guide of the project wins. For look and layout, this skill wins. Where a reference and a primitive differ, the value of the primitive wins.

## 2. Set up

- Code MUST import parts from `@k2b/ui/v2` and MUST load `@k2b/ui/v2.css`, `@k2b/ui/fonts/onest.css`, and `@k2b/ui/icons/tabler.css`.
- The page template MUST put the scope class `k2-ui` on `<body>`. The host owns the app colour on that scope.
- A screen MUST return one `Workspace`. With server rendering, `attachWorkspaces()` MUST run in the browser.
- A v2 screen MUST NOT set `class`, `style`, `size`, or `gap` on a part, and MUST NOT add CSS outside `Canvas`.

## 3. Choose the way

| Task | Way | Read |
| --- | --- | --- |
| new or rebuilt screen | brief, mockup, approval, port, side-by-side | [mockups](references/mockups.md), [gold](references/gold.md), [look](references/look.md) |
| small change to a screen (a field, a column, a state) | build it in the way of that screen | [rules](references/rules.md), [primitives](references/primitives.md) |
| draft without a mockup | copy the closest recipe, keep its structure | [recipes](references/recipes.md), `recipes/`, `images/` |
| filter, sort, or group a list | `defineListQuery`, `FilterBar`, `ListOrder` | [list queries](references/list-queries.md) |
| loading, failed, and busy states | the part that owns the state | [data](references/data.md) |
| check a screen | types, outline, layout measurement, screenshot | [seeing](references/seeing.md), [mistakes](references/mistakes.md) |

## 4. Rules

- A new or rebuilt screen MUST have an approved mockup before it is ready. A screen without one is a draft.
- A mockup MUST start from `mockup/starter.html` and MUST pass the bar and the self-review of [gold](references/gold.md) before review. `mockup/shoot.mjs` takes the pictures.
- A port MUST keep the structure, density, and values of the approved mockup. A change MUST go into the mockup first.
- In a port, the frame MUST come from primitives. The body is a `Canvas` with the markup of the mockup. Each marked block MUST become its primitive.
- A port is done when the side-by-side with the mockup shows no difference at 390, 1024, and 1440 px.
- Each need has one part. The agent MUST take it from the table in [rules](references/rules.md).
- If no part fits, the agent MUST use the nearest part, MUST write `// k2b-ui gap: <what is missing>` at that place, and MUST report the gap. It MUST NOT build a replacement.
- The agent MUST run the checks of [seeing](references/seeing.md) in order, from the cheapest, and MUST fix each finding before the next check.
