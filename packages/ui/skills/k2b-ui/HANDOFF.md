# Handoff: building screens for an app on @k2b/ui

For an agent that builds screens for an application outside the Cloud
repository that uses `@k2b/ui`, such as an operator's own app. Read this
page first, then the skill.

## Where everything is

- **The skill** ships inside the package: `node_modules/@k2b/ui/skills/k2b-ui/`
  (or it was handed to you as a folder with the same content).
  Start with `SKILL.md`. Read `references/mockups.md` (how a mockup is built
  and ported) and `references/gold.md` (the 12/10 bar and the gold
  references) before your first mockup.
- `look.md` and the starter agree; if they ever differ, the primitive's value wins.
- **The mockup kit** is `mockup/` beside `SKILL.md`: `starter.html` (a
  frame with sidebar, list and detail, every state behind a `#hash`) and
  `shoot.mjs` (screenshots at 390, 1024, 1440 and 1920 px after the fonts
  have loaded).
- **Styles and fonts** come from the same package: `dist/v2.css`,
  `dist/onest.css` and `dist/tabler.css` (imported in code as
  `@k2b/ui/v2.css`, `@k2b/ui/fonts/onest.css`, `@k2b/ui/icons/tabler.css`). Load them from `node_modules`, or
  from a CDN with the exact version your app uses
  (`https://cdn.jsdelivr.net/npm/@k2b/ui@<version>/dist/v2.css`).
- **The rules of v2** are in the skill. When your app's own guide says
  something else about its domain (names, workflows, data), the app wins;
  for look and layout, the skill wins.

## Two phases

- **Mockup (works with any published `@k2b/ui`):**
  `mockup/starter.html` needs only `v2.css`, `plex.css` and `tabler.css`;
  `mockup/shoot.mjs` needs Playwright. This is where the work starts.
- **Port (needs `@k2b/ui` 0.67.0 or later):** the frame and
  marked blocks become `@k2b/ui/v2` components (`Workspace`, `Nav`, `Mark`,
  `Menu`, `Dialog`, `Chip quiet`, `attachWorkspaces`, `@k2b/ui/v2/list-query`).
  Check first, in the app's folder:
  `node node_modules/@k2b/ui/skills/k2b-ui/port/check.mjs`. It prints "Ready to
  port" or names what the installed version lacks and exits 1; then keep to
  the mockup until the app can upgrade.

### Newer than 0.67.0

The recipes compile with 0.67.0. These parts come with the next release; until
then draw what 0.67.0 has and name the gap:

- `href` on the number of `Figures`, a `StatusRow` lead or fact, a `TileStat`;
- `VirtualList`, `Table virtual` and `paging`;
- `busy` on an `Action`;
- `count` and `current` of `Cells.Cell`;
- in `Loading`: `lead="icon"`, `marks`, `time`, `action`, `groups`;
- a step with `state: "late"` and its `reason`;
- a row's `action` in its own column beside its time or in three-line rows;
- `RecordHead wrap` on the desktop.

## How to start a screen

1. Write the screen brief (`references/look.md`, section 1).
2. Copy `mockup/starter.html`, pin the package version, set your app's
   colour (`--app` at the top of the CSS), and replace the content with
   your screen. Keep the frame's numbers.
3. Fill it with realistic, dense, invented data; draw every state behind
   its `#hash` (`#empty`, `#loading`, `#failed`, `#worst`, `#detail`
   for the open detail on the phone). A state sets every number that
   depends on it.
4. Take the images:
   `node mockup/shoot.mjs my-screen.html shots --states 01-list=default,02-empty=empty,03-loading=loading,04-failed=failed,05-worst=worst`
   and `--states 06-detail=detail --widths 390` (needs Playwright, pinned so
   every agent sees the same rendering:
   `npm i -D playwright@1.65.1 && npx playwright install chromium`).
5. Run the self-review in `references/gold.md`. Below 12, rework it before
   anyone sees it.
6. Publish the HTML, the brief and the images where the reviewer can open
   and comment on every frame; caption each frame with a short title and at
   most one sentence. Name the version in the mockup's header comment and in
   the published title or label ("v3").

## What "done" means

- **Mockup done:** it clears every point of the 12/10 bar in
  `references/gold.md` at every width and state. The self-review says it is
  visibly clearer than today's version.
- **Screen done** (port phase, after `port/check.mjs` says ready): the approved mockup is ported 1:1 with `@k2b/ui/v2` (the
  frame from primitives, the body as the mockup's markup in a `Canvas`).
  There is a side-by-side at 390, 1024 and 1440 px with no visible
  difference, the server renders the first view, axe reports no
  violations, and nothing shifts. See "Port it" in `references/mockups.md`.
- **Never done:** a screen built without an approved mockup. It stays a
  draft, however clean it looks.

`@k2b/ui/v2` is provisional: names and props may change between releases.
Check the types and the skill of the version you install.
