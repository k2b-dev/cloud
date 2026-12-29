---
title: Application shells
navTitle: Application shells
section: Frontend
order: 830
description: Choose the shared shell that matches an application's information structure.
tags: [shells, workspace, ui]
updated: 2026-12-22
---

# Application shells

Choose a shared shell before arranging domain content. A shell gives the page
stable responsive geometry and interaction behavior; it does not load data,
authorize resources, or register the app in Cloud navigation.

Wrap the shell in the shared [Layout](/en/docs/frontend/layout-and-navigation),
then keep domain data and actions inside the application-owned content slots.

With `defineApp({ pageSwap: true, ... })`, in-app navigation replaces the
`Layout` content column while the rail, panel slot, and provider document stay
mounted. The panel keeps drafts and pending work across swaps.
See [Page swaps](/en/docs/frontend/url-state-and-navigation#cloud-page-swaps).

## Choose a shell

| Surface | Primitive |
| --- | --- |
| App start page with resource cards | `AppOverview` |
| Sidebar, main content, and optional detail | `AppWorkspace` |
| IDE-like resizable editor | `Panes` inside `AppWorkspace.Main` |
| Stable list and reader split | `AppWorkspace.MainPane` |
| Contextual selected item | `AppWorkspace.Detail` |
| Activity, preview, or composer | `AppWorkspace.BottomDrawer` |
| Resource settings | [`SettingsDialog`](/en/ui/v2/dialogs-and-overlays#settings-in-one-window) from `@k2b/ui/v2` |
| Complex editor dialog | `PanelDialog` |
| Tabular records | `DataPanel` and `DataTable` |
| Metrics | `StatGrid` and `StatCell` |
| Page in the Cloud app (preview) | `PwaLayout`; see [Pages in the Cloud app](/en/docs/frontend/mobile-app-pages) |


## Build an overview

`AppOverview` contains a page header, a main area, and an optional aside. Put
the single primary action, such as a create button or menu, in its `actions`
slot, and lay out a small set of objects with `AppOverview.Cards` and
`LinkCard`.

Use it for orientation and first actions. Do not turn it into a dashboard of
every application capability.

## Build a workspace

```tsx
<Layout c={c} title="Inventory" fullWidth fullPage>
  <AppWorkspace mobileSurface="flush">
    <InventoryWorkspaceNavigation />
    <AppWorkspace.Sidebar collapsible>
      <AppWorkspace.SidebarDesktop>
        <AppWorkspace.SidebarBody>
          <InventoryNavigation />
        </AppWorkspace.SidebarBody>
        <AppWorkspace.SidebarFooter>
          <AppWorkspace.SidebarItem icon="ti ti-settings">
            Settings
          </AppWorkspace.SidebarItem>
        </AppWorkspace.SidebarFooter>
      </AppWorkspace.SidebarDesktop>
    </AppWorkspace.Sidebar>
    <AppWorkspace.Content>
      <AppWorkspace.Main>
        <InventoryTable />
      </AppWorkspace.Main>
      <AppWorkspace.Detail
        id="item-detail"
        open={Boolean(selected)}
        width="md"
      >
        {selected && <ItemDetail item={selected} />}
      </AppWorkspace.Detail>
    </AppWorkspace.Content>
  </AppWorkspace>
</Layout>
```

Selection belongs in the URL. The server must be able to render the same
detail after reload. See
[URL state and navigation](/en/docs/frontend/url-state-and-navigation).

`AppWorkspace.Content` hosts Main and floating Detail. Detail must be a direct
child, possibly through a Solid island wrapper.
Keep geometry IDs stable. Do not add another grid or resize handle.

From 1024 px, signed-in layouts expose the panel and Search through the app bar.
Their header controls exist only on phones.

## Offer a page beside other apps

Declare `panel: { href, label, icon, requiresRoles? }` in `defineApp()` to offer
one application page in Cloud's panel slot. Render that route with
`PanelLayout` from `@k2b/cloud/ssr`. From 1024 px, the open column narrows the
app area, which Cloud supplies as the workspace's `k2b-app-area` host. Below
1024 px it overlays the app as a phone sheet.
See [Offer a panel](/en/docs/platform/panels) for authorization, opening,
keyboard controls, loading, and persistence.

## Add contextual detail

Below 1024 px, Detail is a sheet over the lower 55% of the window; Main's rows
scroll above it and the grabber switches to full height. From 1024 px it is a
column if it fits beside Main's minimum, otherwise it waits behind **Details**.
The column shares the workspace surface, with an 8 px inset. Selecting an
item opens a waiting Detail directly as a drawer, flush with the app card's
edge. Escape parks it without closing the selection. Opening Cloud's panel
parks the drawer; closing the panel restores the column if it fits.

Pass `onClose` the existing close or deselect action for column Escape and
phone dismissal gestures. A waiting drawer parks without calling it.
`onStep` steps through the items for J and K; return the Main element that
shows the new item so Escape, F6 and the reveal follow it. A detail that
the page renders on the server only cannot pass a function; mark the panel’s
own close button or link with `data-workspace-detail-close`; column Escape
and phone dismissal click it. Omit both for permanent context. The application still
owns `open` and URL selection. The panel’s Escape, J, K, and F6 run after the
page’s own keyboard handlers, so a handler that uses one of these keys for
local state calls `preventDefault()`. Open menus and dialogs keep these keys;
passive tooltips allow J, K and F6. Tooltip and reaction hints handle Escape
first to dismiss themselves.

Opening reserves the column immediately, then slides the panel in. Closing
slides it out over 140 ms with the column still reserved, then returns the
room in one step. The initial server-rendered panel appears without motion;
the OS reduced-motion setting or `data-k2b-motion="reduced"` on `<html>`
makes opening and closing instant; see [Motion](/en/ui/motion).

For DataTable, pass `scrollClass="k2b-detail-trail"` to keep column widths
while the scroller narrows beside the panel. Closing returns the full width
without extra space. The trail is the clipping scroll viewport and carries
`--k2b-radius-surface`, one border less inside a Paper frame. Put it directly in Main's content box with
`scroll={false}` on Main and no vertical scroller around it; a reserved
scrollbar gutter would widen the gap before the panel beyond
`--k2b-workspace-detail-inset`. Mark a board's horizontal scroller with
`k2b-detail-trail` as well: under an open waiting drawer, the marked scroller gets
the drawer's width as space at its end, so its last column scrolls out from
under the drawer.
The week and day views of `Calendar` mark themselves.
See [AppWorkspace](/en/ui/layout/workspace#detail-and-panel) for focus, keyboard
shortcuts, gestures, motion, and sizing.

## Choose a dialog

- Use `prompts.form()` for a small form.
- Use `prompts.dialog()` for custom compact content.
- Use `SettingsDialog` from `@k2b/ui/v2` for settings with several categories.
  It opens its own window. Use a page for categories that need their own URL.
- Use `PanelDialog` for a multi-section editor.

The shared dialog core owns focus trapping, Escape, backdrop, and layering.

See [Forms, prompts, and feedback](/en/docs/frontend/forms-prompts-and-feedback)
for input and mutation behavior.

Do not restyle a shared shell locally. Improve the primitive when the design
system cannot express a recurring requirement.

Inspect current examples in the [UI catalog](/ui).

## Supply mobile navigation

Cloud owns one mobile menu below 1024 px. The header launcher opens the current
workspace menu by default; **All apps** switches to the application grid.
On pages with `WorkspaceNavigation`, the phone title becomes **Name ⌄** and
opens that same menu. Pages without workspace navigation keep a plain title.
The sheet header combines the workspace name and **All apps** in one segmented
control. An application without its own navigation gets no header row: the
sheet shows only the application grid, and the handle, backdrop, Escape, and
Back dismiss it. Closing the menu keeps a filter applied inside it.
After opening a result, Back returns to the filtered list.

All apps uses a three-column grid and a local search over app
names and descriptions. Signed-in users also find their profile, theme, language, and
sign-out actions there; the mobile header has no separate profile menu.
From 1024 px the app bar replaces the header, and `AppWorkspace` shows its own
navigation: the sidebar sits beside the work area. Where the app area is
narrower than 64 rem, such as beside Cloud's panel, the workspace keeps its
list panes side by side, and its sidebar is an overlay: the head at the top of
the workspace holds the button that opens it and the page title. The overlay
closes with Escape, a tap beside it, or a choice in the navigation, and focus
returns to the button. A `mobile="stacked"` overview list becomes one
horizontally scrolling row of object chips above the content instead. **All**
at its end opens the complete sidebar: a bottom sheet below 64 rem and a
centered dialog from 64 rem. Applications need no code for either.

For SSR link navigation, render the public island once alongside the outer
sidebar:

```tsx
import WorkspaceNavigation from "@k2b/cloud/ssr/WorkspaceNavigation.island";

<WorkspaceNavigation label="Inventory" items={[
  { id: "items", label: "Items", href: "/app/inventory/items", active: true },
]} />
```

For reactive state or local actions, use `WorkspaceNavigationProvider` inside
the owning application island:

```tsx
import { createNavigation } from "@k2b/ui";
import { WorkspaceNavigationProvider } from "@k2b/cloud/ssr/islands";

const navigation = createNavigation({
  items: () => [
    { id: "items", label: "Items", href: "/app/inventory/items", badge: count() },
    { id: "new", label: "New item", action: "new", disabled: saving() },
  ],
  onAction: action => { if (action === "new") openEditor(); },
});
<WorkspaceNavigationProvider label="Inventory" navigation={navigation} />
```

The server sends a snapshot for a menu opened before the island runs.
Use `entries={40}` to limit that snapshot to the first 40 rows and the path
to the open entry. After mount, the menu reads the live navigation directly.
The browser builds no second snapshot.

A page on `@k2b/ui/v2` puts its sidebar away on phones. Render
`V2WorkspaceNavigation` once inside the application island with the same groups
and foot as its v2 `Nav`; the phone bar's title becomes the menu and lists them:

```tsx
import { V2WorkspaceNavigation } from "@k2b/cloud/ssr/islands";

<V2WorkspaceNavigation label="Inventory" groups={groups()} />
<Workspace sidebar={<Nav title="Inventory" icon="box" groups={groups()} />} …>
```

A group with a name becomes a section, a `nested` entry stands under the entry
before it, always open and without a toggle, and `current`, `count` and
`dot` carry over. A folding entry (`items`) folds in the menu too, open while
it holds the open entry. An entry's `menu` becomes its row's menu, and the
deeds of a group's "…" (`action` with `items`) follow the group's entries; a
group's single icon button and a submenu stay in the sidebar. A tap opens an
entry the way the sidebar does: in place through its `onNavigate`, otherwise
as a page; an entry without a link runs its `onClick`.

For a sidebar action that opens global search within the application, pass
the same `NavItem` with its `onClick` to `V2WorkspaceNavigation` as `search`.
On a signed-in phone the bar runs that action when no page search field is
visible. The person can remove the application chip to search everywhere.
On a public page a signed-out visitor has no search button in the bar, so
the action appears first in the phone menu.

When the sidebar has a search of its own entries (`Nav search`), pass the same
object as `filter`. The phone menu then shows its field above the entries.
Pass the groups as the search leaves them, as you do to `Nav`.

When the page works inside one container that the person can switch, such as
a base or a notebook, pass `switcher` as well: an accessor of the same
`AppWorkspaceSidebarSwitcherProps` that
[Layout and navigation](/en/docs/frontend/layout-and-navigation) describes. The phone menu
then shows that switcher above the entries and calls its `onLoad` when it is
first reached.

A long navigation stays light. The page carries the first 40 entries and the
way to the open one, for a menu opened before the island runs; the island
gives the menu every entry once it runs, and builds them only when the menu
first opens. Outside an island the menu keeps those 40 entries, so render
`V2WorkspaceNavigation` inside the application island.

A page with its own menu "…" in its head passes the same label and entries as
`menu`, and marks that head menu `hosted`. On a phone the bar then shows the
"…" beside its search, from the server's first frame on, and the head lets its
own go, so the head keeps its room for its views. On a wide screen the "…"
stays in the head. Before the island runs, the bar's menu opens its links; its
actions wait for the island.

```tsx
<V2WorkspaceNavigation label="Projekt Nord" groups={groups()} menu={{ label: "More actions", items: spaceMenu() }} />
<Workspace head={<Bar start={<Tabs …/>} end={<Menu label="More actions" hosted items={spaceMenu()} />} />} …>
```

Keep permission filtering, labels, counts, URLs, and actions application-owned.
The provider emits an SSR snapshot, binds handlers on mount, and unregisters on
cleanup. When navigation has a `switcher`, the snapshot also carries its
presentation: current ID, name, optional fact, icon, optional color, and purpose
label. The phone menu therefore shows the same head before hydration, with
**Loading...** in its panel until the island supplies options and handlers;
registering the owner adds no second head or space. The menu opens outside the
app canvas, so Cloud gives it the current app's accent: its active row, the
switcher icon, and the check on the current container look as they do in the
sidebar. Links remain usable before
the application island loads. Until the owner is ready, action-only entries, also in `actions`, and every inline action
remain disabled, and `expanded` items only set where their disclosure starts,
then toggle locally. Do not register embedded
inspectors, reference windows, or builder previews as the Cloud workspace.
They keep local content controls.

Cloud waits for the shared dialog to close before running a selection. When
the address stays the same, the dialog removes its temporary history entry.
An action with `keepOpen: true` runs while the menu stays open. Use it for
a filter or sort order. If the action reflects the new state with
`replaceUrl` from `@k2b/ssr/nav`, the filtered address stays in history.
Back can then return to the previous filter.

Back, Escape, the backdrop, the close button, and a handle drag dismiss
the menu. Changing to desktop also closes it. The menu renders its rows anew
each time it opens; keep folds between openings with `expanded` items and an
`onExpandedChange` handler on the controller. App-to-app navigation replaces
the registered owner; an old island cannot unregister the new owner's menu.

`provideWorkspaceNavigation(navigation, { label, owner })` is the lower-level
binding for hosts that already own a stable element. Both options are accessors;
`owner` must return the mounted outer navigation marker. Prefer the component
unless that explicit DOM ownership is needed.
