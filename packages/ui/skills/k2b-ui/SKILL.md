---
name: k2b-ui
description: >
  Build screens with @k2b/ui/v2 in a SolidJS project that is not a Cloud
  application: from an approved HTML mockup that is ported 1:1, or from
  recipes for a small change or a draft. Use this skill only when the
  project does not use @k2b/cloud and code imports from @k2b/ui/v2 or a
  task asks for a new or rebuilt screen: mockups, ports, frames, lists,
  tables, records, forms, states. For a Cloud application, use the
  cloud-ui skill instead; it is the entry to the same references.
---
# Build a SolidJS screen with @k2b/ui/v2

For Cloud applications start with `cloud-ui`. Otherwise use this skill
from `node_modules/@k2b/ui/skills/k2b-ui/`. Use the recipes and tools
shipped with the installed package.
This edition needs the version it ships with. Read it from the package’s
`package.json`. Check its public types before use.
The project owns domain terms, data and workflows.

## Required reading

Read only these sections in order.

1. [Before building a screen](references/rules.md)
2. [From brief to approved screen](references/mockups.md#from-brief-to-approved-screen). New and rebuilt screens require approval before implementation.
3. [Review checklist](references/gold.md)
4. [Standalone setup](#standalone-setup)
5. [Before handoff](references/seeing.md#before-handoff)
6. [Choose a pattern](references/recipes.md#choose-a-pattern). Read the matching entry.

For gaps follow the first section. Use [primitives](references/primitives.md)
for combinations, [look](references/look.md) for measurements and
[mistakes](references/mistakes.md) for diagnostics.

## Standalone setup

- Load `@k2b/ui/v2.css`, `@k2b/ui/fonts/onest.css` and `@k2b/ui/icons/tabler.css`.
  Put `k2-ui` on the body. The host supplies the app colour and locale.
- Import the parts and `useLocale` from `@k2b/ui/v2`. Return one `Workspace`.
  For shortcut labels run `keyboardPlatformScript` from `@k2b/ui` in the head.
- Call `attachWorkspaces()` once for server-rendered frames outside islands.
  Register its cleanup. Island workspaces attach themselves.
- Render authorized initial data on the server and keep the first client
  view identical. Derive reloadable state from the URL. Preserve Back and
  Forward. Bind interaction to the smallest component that needs it.
- Centre a shared motif and one sentence, without a title, in every empty content area, including sections.
  For no matches use `search` or `filter` with an underlined `inlineAction`.
  Keep controls. Remove the preview and divider.
- Page growing lists and window long results with `VirtualList` or `Table`
  with `virtual`. Keep stable keys. Follow [list queries](references/list-queries.md)
  for view changes and [data](references/data.md) for query state, mutations
  and recovery.
