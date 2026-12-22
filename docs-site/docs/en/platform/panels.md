---
title: Offer a panel
navTitle: Panels
section: Platform services
order: 588
description: Offer an authorized application page beside the current Cloud app.
tags: [panels, applications, layout, ssr]
updated: 2026-11-15
---

# Offer a panel

An application can offer one page in Cloud's panel slot. Signed-in readers can
open it beside the app they are using. Cloud owns the slot, sizing, provider
tabs, loading feedback, and focus return. The application owns the page, its
routes, data, and authorization. Built-in and third-party applications use the
same contract.

Installed Chat and Assistant applications offer their existing conversation
workspaces in the slot, subject to their normal route and conversation
permissions. Both use the same `panel`, `PanelLayout`, and context APIs as other applications.

Chat starts in the discussion about the host page's resource when the page
shares a scope that a discussion provider declares as its container; see
[Chat system conversations](/en/docs/operations/chat-system-chats#open-beside-the-resource).
Its head offers **All chats** and a way back to that discussion, but no full view link.
Chat keeps text drafts per reader and conversation in the current browser tab.
Panel and full view synchronize their saved text. If both edit before synchronization,
Chat preserves the local text and shows the competing saved text for an explicit choice.
Loading a conversation does not prevent closing the panel.
Assistant saves drafts and uploaded references through its existing conversation
service. Switching providers, closing, and opening the full view retain saved
drafts; unfinished uploads, conflicting drafts, and unconfirmed sends keep the
current provider open with recovery controls. Pending resource insertion and image
preparation are protected too. A browser storage error keeps recovery controls
visible and pauses Chat editing and sending until storage works again, so an unread
or uncleared stored draft cannot be overwritten or reappear after sending. It does
not prevent leaving when there is no unsaved work. Chat also keeps
the current conversation open while preparing a send; if preparation fails, the
text returns to the composer.
Both composers become editable only
after their leave guard and draft restoration are ready. If a send or queue response
is lost, Assistant offers a status check and a retry of the same submission. When
its status remains unknown, **Leave despite unclear message status** requires
confirmation. Leaving does not cancel or retry the message. The confirmation
explains which local text and attachments will be discarded; other drafts and
unfinished uploads or saves remain protected. An unconfirmed conversation creation
keeps its original request identity and waits for an explicit retry. If another tab
has since saved a draft in that conversation, Assistant shows both drafts for the
reader to resolve instead of replacing the saved draft. A second local draft in
that conversation is saved before retrying creation. If it cannot be saved or
changes during the retry, both local drafts stay protected until resolved.
An empty creation attempt can be
abandoned with a separate explanation in the same exit dialog; this does not delete
a conversation that may already exist. A nonempty new draft remains protected. A definitive creation refusal clears the old
attempt and offers an explicit new attempt while retaining that draft. Network and
server failures continue to retry the same creation identity.
Assistant's ordinary autosave does not display a warning card. A blocked attempt to
leave shows the save controls until the work is saved. An unclear send locks only
its own conversation; the notice links back to it while other conversations remain usable.
On phones, reopen the sheet after
a page reload. Browser termination and forced native navigation cannot guarantee
recovery of unsaved work.

Assistant starts without choosing an unrelated recent conversation. The panel
shows the composer without a head row or start suggestions. A quiet row under the
composer offers **All chats**, which opens the Assistant application in the
application window at the current conversation, so the chat list and that chat
are both there. In an ongoing conversation the same row also offers **New chat**.
Application commands in Assistant's composer are available in the full view. A shared page reference enters
the draft only through **Attach current view**, after the existing resource
reader checks access. Later host context changes never reassign that attachment
or an already submitted turn.

## Declare and serve the page

Declare one `panel` in `defineApp()`:

```ts
import { defineApp } from "@k2b/cloud";

export const app = defineApp({
  id: "inventory",
  name: "Inventory",
  icon: "ti ti-box",
  description: "Track stock",
  baseUrl: "http://inventory:3000",
  routes: ["/app/inventory", "/api/inventory"],
  panel: {
    href: "/app/inventory/panel",
    label: "Stock lookup",
    icon: "ti ti-box",
    requiresRoles: ["user"],
  },
});
```

`href` must be a same-origin path below an application-owned route. External
URLs, protocol-relative URLs, and paths that escape the route are rejected at
startup.
`code: true` says the panel works on the Code of the page's resource with the
person. The shared [Code page](/en/docs/platform/code-page) then offers
"Edit with <label>" and opens this panel; it must be a boolean.
`label` and `icon` must be nonempty strings. Translate the label with
`presentation.translations[locale].panelLabel`; the label defaults to the
application's base locale. Cloud sorts visible providers by `order` first,
lowest first, then by localized label, then application ID. Providers without
`order` follow those with one. `order` is an optional safe integer; any
application may declare it, so built-in applications get no extra priority
mechanism. The first visible provider is the default tab until the person picks
another one.

Serve a GET page at the declared path with the normal identity, runtime, and
permission middleware. Inside the application's SSR handler, render:

```tsx
import { PanelLayout } from "@k2b/cloud/ssr";

<PanelLayout c={c} title="Stock lookup">
  <StockLookup />
</PanelLayout>
```

`PanelLayout` sets the page title and request locale and renders a viewport-height
flex column with the reader's theme. Every provider page inherits its declared
app accent on the body, as in `Layout`, including v1 pages and body-mounted
overlays. It includes the provider runtime, without
Cloud's rail, header, footer, banners, or another panel slot. Use it for the
provider page instead of nesting `Layout` inside the iframe. Keep same-origin
embedding allowed; see [Build and deploy](/en/docs/operations/build-and-deploy#enable-panel-providers).
The embedded provider page follows the host's light or dark theme live, without
reloading. `AppWorkspace` works inside `PanelLayout` as in `Layout`; its sidebar
and detail sizes are not saved for the panel page.

`PanelLayout ui="v2"` (provisional, like `@k2b/ui/v2`) is the same contract
as `Layout ui="v2"` for a provider page built with `@k2b/ui/v2`: the panel
page is the v2 scope on the v2 surface, `--k2-app` is the provider's accent,
and `--k2-app-ink` its readable tone in each theme, on the body, so v2
overlays read them too. The page's island returns one `Workspace`, which
fills the panel. Its text edge is 16 px at every panel width, as on the
phone. Use it only on a page whose content is built with `@k2b/ui/v2`.

```tsx
<PanelLayout c={c} ui="v2" title={t.assistant}>
  <AssistantPanel data={data} />
</PanelLayout>
```

Links stay in the panel only below the declared panel path. A same-origin link
outside it goes through the host's ordinary page navigation. A page in the
current app can keep the panel, its unfinished input, and its pending work.
Changing apps loads a new document. Links with a target other than `_self`,
a `download` attribute or modifier keys keep their browser behavior. A click
handler that calls `preventDefault()` wins.
Navigation by script or form submission is the provider's own: keep it below
the panel path.

`requiresRoles` filters visibility only, using the same role rules as app
navigation. **The slot grants nothing.** The provider route, APIs, and services
must still authorize every request. Anonymous pages have no slot, and an
application can hide it on a particular page with `Layout panel={false}`.

## Open, switch, and close

From application browser code:

```ts
import { closePanel, openPanel } from "@k2b/cloud/browser/panel";

const accepted = openPanel("inventory", { search: "q=bolts" });
if (!accepted) window.location.assign("/app/inventory");

// In an action that closes the current panel:
closePanel();
```

`openPanel` returns `false` without changing the page when there is no slot or
the provider is not visible. Keep the caller's ordinary navigation in that
case. An accepted request loads the controller on demand, parks any open
workspace detail drawer, and moves focus into the panel. `search` replaces the
provider URL's query; a leading `?` is optional. A request with `search` loads
that address even when the reader has moved to another page inside the panel. Values other than strings and
strings longer than 2048 characters are ignored. Search is never stored in the
panel cookie.
Inside a provider page, `openPanel()` returns `false` because that page has no
slot.

Cloud shows a Panel button in the rail and phone header when a provider is available. Multiple providers have tabs; a single provider has a title. Tab arrows and Home/End move focus; click, Enter, or Space activates a provider. Switching unloads the old iframe, leaving only one provider loaded.

### Protect unfinished work

An editable provider can prevent the slot from removing its current page:

```ts
import { onPanelBeforeLeave } from "@k2b/cloud/browser/panel";

const dispose = onPanelBeforeLeave(() =>
  draftsAreSaved() && !hasUnconfirmedSends() && !hasPendingUploads()
);
// Call dispose when the editor unmounts.
```

Register before enabling editing. Cloud calls the guard synchronously in the
current same-origin provider window, so it sees the latest input rather than a
previously posted busy flag. Registered guards apply even while the separate
`PanelRuntime` island is still loading. Return `true` only when the page can be restored
safely. A `false` result, exception, or non-boolean result keeps the current
provider open. If several guards are registered, all must allow leaving.
Providers without guards keep their existing behavior.

The guard covers slot-controlled close, provider switch, search retarget,
reload, and viewport or phone-history transitions that would unload the
provider. Ordinary same-origin links from a guarded panel also pass through
this check, including links to the full application. Modified clicks,
downloads, explicit targets, form submissions, and script navigation retain
their browser or application behavior. If such navigation has already replaced
the provider with a cross-origin document, the old guards no longer exist;
Cloud allows closing, switching, or retrying that frame.

When a guard blocks a change, Cloud shows a notice and a button that returns
focus to the provider. Save, retry, conflict resolution, and send confirmation
remain the application's responsibility. After resolving them, the reader
requests the change again. Cloud never queues the blocked destination or
discards work automatically. `openPanel()` still returns whether the opening
request was accepted; `true` does not mean that a guarded switch completed.

Keep normal draft persistence and native `beforeunload` protection as well.
The guard cannot prevent hard navigation, closing a tab, browser termination,
or a security-driven removal. Native unload prompts are browser best effort.
Context withdrawal takes effect immediately and cannot be vetoed.

Ctrl+J, or Cmd+J on Apple devices, opens or closes the panel. It also closes the
panel from inside a provider. Escape closes it when focus is inside the slot or
provider. A provider's menu, dialog, or search field can keep Escape by calling
`preventDefault()`; the provider runtime checks after event dispatch finishes.
While a modal dialog is open in the provider page, Escape belongs to that
dialog and never closes the panel.
Ctrl+K, or Cmd+K on Apple devices, inside a provider opens the host page's global
search when that page offers it.
The close button also closes it. `closePanel()` works both in the host app and
inside the provider page. Focus returns to the opener, or to the app's main area
if the opener is gone or hidden. Opening a workspace Detail does not close the
panel.

## Size and persistence

| Viewport width | Panel form | Effect on the app |
| --- | --- | --- |
| From 1024 px | Right column | Narrows the app area and its workspace host |
| Below 1024 px | Bottom sheet | Overlays the app; the grabber toggles full height |

With the panel column open, the app area beside it is the app's
`k2b-app-area` host from the server frame. Application chrome tied to the
workspace sidebar or levels follows that host width, as the workspace does:
the app behaves like the same app in a window as wide as its host. Shell focus
hides the workspace navigation only when the host is at least 64 rem; below
that, **Show navigation** still opens its overlay. See
[AppWorkspace: Host width](/en/ui/layout/workspace#host-width).

The column defaults to 26 rem, or 21.5 rem below a 1280 px viewport. Its
separator resizes between 20 and 36 rem. Arrow keys change width by 1 rem,
Shift+Arrow by 4 rem; Home and End select the bounds. Double-click the separator,
or focus it and press Enter, to return the column to its default width and forget
the stored width.
Dragging below a raw 16 rem width shows **Release to close the panel**, while
the visible width stays at least 20 rem. Release closes it and keeps the width committed before
that drag. Moving back above the threshold cancels the close intent.
During a drag, Escape restores the previous width and keeps the panel open.
Release Escape and press it again to close the panel. Keys used for text
composition stay with the input method.

From 1024 px, `cloud_panel` remembers only open state, provider ID, and optional
width in rem for one year (`Path=/`, `SameSite=Lax`, `Secure` on HTTPS).
It stores no URL, search, or page context. The server reads it to draw the open
slot and app width in the first frame; starting the runtime must not shift the
layout. Drawer and column share this persisted open flag. Printing hides the
slot.

Focus pages (`Layout focusMode`, such as pop-out editors) start with the panel
closed and never write the cookie, so a pop-out window does not change the
panel of the main window. Ctrl+J or Cmd+J opens the panel there.

The phone sheet has a separate, transient flag. Below 1024 px the controller
never writes the panel cookie. A new document always starts with it closed.
Back and Forward between app pages, a restored page, and an in-page navigation
of the app that adds a history entry close the sheet; the last needs a browser
with the Navigation API. History entries of the provider page stay with the
panel: Back after a navigation inside the panel shows the panel's previous page. Replacing the URL for page state keeps the sheet open.

The sheet opens at full height below the title row, so a provider's page and
the consent question are never cut off. Its handle stays a button: Enter,
Space, or a tap switches between full and a little over half the height, and
its name says which way it goes. Dragging the handle moves the sheet with the
finger; on release it snaps to the nearer height, taking a flick's speed into
account, and a drag well below half the height closes the panel as its close
button does. The snap animates with the sheet transition, which reduced motion,
from the system or the Cloud preference, makes instant. Each opening starts at
full height again. While the sheet is at half height, a regular page can scroll
its last row above it.

## Host a provider-owned resource page

`createPanelFrameHost` from `@k2b/cloud/browser/panel-frame` owns one frame inside a
given `container`. Each consumer creates and disposes its own instance; it is
not the shell slot controller. Pass `locale`, `onStateChange`, `onReady`,
`onClose`, `onNavigate`, `onSearch` and `canNavigate`. Call
`mount({href, provider, title})` for the same-origin `PanelLayout` route.
`transitionTo(action)` applies the synchronous leave guard before replacing or
closing it. `canLeave()` checks without showing a notice; `transitionTo` returns
whether the change ran and shows the leave notice when blocked.
`unload()` removes the current frame; `dispose()` releases its
listeners, timer and frame. Calls after disposal do not affect a later owner.

The host validates the current frame window, origin and message schema, waits
for readiness, and handles close, navigate and search through the consumer's
callbacks. The consumer owns its loading/error/retry surface, navigation policy
and focus. The shell additionally passes its `initialFrame` for SSR adoption
and `decorateFrame` for shell-specific styling and attributes. A resource tab
uses neither: it must not appear in the shell's frame selectors.

An application may expose a reader's optional semantic `frame` link to such a
page. Authorize the route exactly as the normal resource path. Render only
`PanelLayout`, never another shell or Assistant panel. The page uses the same
provider runtime and unfinished-work guards. Resource hosts must reauthorize
the reference on restore and route ordinary navigation to the full provider
application. A reference or frame URL grants no access.

## Loading and message boundaries

Readiness must not wait for on-demand code. Render a provider's static content
as server HTML and keep its islands small; load heavy controls when the reader
first reaches for them or when the browser is idle. `PanelRuntime` defers
nothing: the ready mark and message, keyboard forwarding, link routing, theme
sync, the context receiver, and the workspace controller stay eager.

`PanelLayout` posts `{ type: "cloud.panel.ready", v: 1, provider: appId }` to the
parent with `location.origin` as the target origin, and marks its own document
as ready. When the server rendered the slot open, the provider can be ready
before Cloud's panel code has loaded; Cloud then reads that mark from the
same-origin iframe instead of loading the provider again. Its close shortcut posts
`{ type: "cloud.panel.close" }`. Cloud accepts messages only from the current
iframe window at the host's origin. Ready requires exactly `type`, `v: 1`, and
the active provider ID. Close accepts exactly `type`, with an optional `v: 1`.
Arrays, extra fields, unknown providers, and other versions are rejected.

Without ready within 10 seconds, the slot shows **The panel did not load** and
**Try again**. Retry replaces the iframe and starts a new timeout. A late valid
ready message also recovers. The timeout covers the loads the slot starts:
opening, retrying, and switching providers.
Pages reached through links inside the panel show as the browser loads them.
Loading and failure surfaces occupy the same box,
so they do not move the app.

## Page context

The place is the workspace or container. A detail is what the person has
opened inside it. The same page context reaches each allowed provider. For
example, a mail conversation can change while its mailbox stays open.

```ts
type PanelPageContext = {
  v: 1;
  seq: number;       // Increases when the place, detail or page changes.
  pageId: string;    // One UUID for the document, including its page swaps.
  app: string;       // Host application ID.
  scope?: { type: string; id: string };
  open?: { type: string; id: string }[];
};
```

`open` holds one or two distinct [resource references](/en/docs/platform/resource-references)
owned by the current app. The most specific detail comes first, for example
a record followed by its table. The property is absent on an overview. Never
include focus, selected rows, titles, text, credentials, or grants.

Cloud matches an authenticated, successful page against its app's declared
resource pages with readers. An unambiguous match supplies a detail when it
differs from the place. No extra resource read runs during render. Use
`Layout context={{ scope, open }}` when the address alone cannot describe
the view. Always supply the detail from loaded data when a page can render
successfully with a missing or refused item. Pass `open: []` to suppress
inference, including on an error displayed inside a successful page.

Providers served by Core, which need no consent, also receive the page's
conflict-free keyboard shortcuts next to the context: ID, title, optional
description, key combination, and optional scope. Updates arrive live by
message, never in the provider URL, and clear with the context. The list has
at most 24 entries, with length limits on each string. Providers that need
consent never receive shortcuts, including their titles, even after approval.

Only the visible provider receives context, and only from its current tab.
For changes within an island, pass an accessor to
`publishPageContext` from `@k2b/cloud/browser/panel`. Publish after the
view commits. A pending link cannot supply a new target. For each of
`scope` and `open`, the latest active source providing that field wins.
`scope: null` clears the place and `open: []` clears the detail.
Changing the place also clears any inferred detail from the previous place.
See [Layout and navigation](/en/docs/frontend/layout-and-navigation).

`Layout context={false}` disables sharing for that page, including live
publishers. An invalid scope is omitted. Without a current app or a panel
slot, there is no page context. The slot's cookie stores no context.

### Consent belongs to the shell

Providers served by Core (app ID `core`) are the platform's own surface and
need no consent. Every other provider asks once per provider app. Cloud stores
the answer server-side per person and provider app ID. Unanswered, denied, or
unreadable answers send no context, in either the URL or a message.

Consent controls what the platform delivers to cooperating providers. It is not
an isolation boundary: all applications share one origin and one session, so an
installed application could read another page directly. The operator's decision
to install an application is what protects against a hostile one.

The person chooses **Allow** or **Don't share** in the slot. They can later
change **Share context** in the **⋯** menu, below **Panel from <App>**. A new
answer applies from the moment Cloud has saved it; it does not recall context
already seen. Clicking **⋯** while the panel controls are loading opens the menu
once they are ready. While an answer is being saved, **Share context** stays
disabled and becomes available again when the save finishes.

A provider page that needs the page's context it was not given, such as a chat
bound to a place, can call `askPanelConsent()` from `@k2b/cloud/browser/panel`.
The slot then shows its question again, also after **Don't share**. The page
can only ask: the answer still needs the person's click in the slot, and an
allowed answer arrives as a new context through `onContextChange`. While
context is already shared, the call changes nothing.

- **Withdrawing** stops sharing at the click, before the save finishes. It also
  removes the context from the provider's current address, so reloading the
  provider page does not bring it back.
- **Saves are ordered.** Each answer carries a revision, and a save based on an
  older revision is refused. After such a conflict, Cloud reads the current
  answer and saves the person's choice once more. A newer answer carried by a
  page change supersedes an earlier pending choice. A save that the browser gives
  up on after 10 seconds is rolled back if the server notices the cancellation
  before it commits. A save that still lands later cannot override a newer
  answer, but it applies from the next page load.
- **A failed save** keeps the question open with **Not saved. Try again.**, and
  nothing is shared until the person answers again.
- **Other pages and tabs** that are already open follow the new answer on their
  next page load or in-app page change. A page restored from the browser's
  back/forward cache stops sharing until it has read the answers again.
- Context goes only to the selected provider's page below its panel path; a
  frame that navigated elsewhere receives none. A provider page that the
  browser restores from the panel's own history keeps the context it had
  already seen.

### Read the first context on the server

Cloud puts the first allowed context in the iframe URL's reserved
`cloud_panel_context` parameter. Its value is JSON; `URLSearchParams` handles
percent-encoding. Use the server helper so the first render already knows the
place:

```ts
import { readPanelContext } from "@k2b/cloud/ssr";

const context = readPanelContext(c); // PanelPageContext | null
```

The helper never throws. It rejects oversized parameters before parsing JSON,
and returns `null` for malformed JSON, extra keys, unsupported versions, or
invalid fields. **URL context is untrusted input:** anyone can craft a URL.
Treat it only as a selector, even when it came from Cloud's slot.

`PanelLayout` embeds the validated snapshot for browser code and sets
`Referrer-Policy: same-origin` on the response, so external links and requests
do not receive the context URL in the Referer header. Keep that policy on
provider responses.

### Follow live changes in the browser

```ts
import { getContext, onContextChange } from "@k2b/cloud/browser/panel";

showPlace(getContext());
const unsubscribe = onContextChange((context) => showPlace(context));
// On disposal:
unsubscribe();
```

The first `getContext()` equals the validated server snapshot. Later calls
return the latest accepted host context or `null`. A provider never needs to
write its own `postMessage` code.

The platform sends `{ type: "cloud.panel.context", v: 1, context }` to
`location.origin`. The embedded receiver accepts only its parent window at
that origin and the exact message schema. Once it knows a `pageId`, it drops
other page IDs and lower `seq` values; equal sequence values are idempotent.
An effective place or detail change or an in-app page swap increments `seq`, keeping the
document's `pageId`. With `defineApp({ pageSwap: true, ... })`, the slot and
provider document stay mounted. The context takes the arriving page's app,
place, and details. A page with `context={false}` clears sharing; a later page
continues with the same document id and a higher sequence.
Switching, closing, or withdrawing sharing sends `context: null` before the
old frame is removed or further sharing stops. Null clears the place and details while
preserving the receiver's page ID and sequence ordering.

### Refs never grant access

Read a referenced resource through the provider's own server, using the
session's `actor` and `accessSubject`, the capability dispatcher, and the
owning application's declared reader. The slot adds no token, grant, or
permission. Never take identity or access subjects from context or messages.
When the reader has no access, show **No access** without a resource title.

Providers must not implement their own host `postMessage` protocol, store page
context, treat a ref as permission, or forward context to third parties
without the person's action. Gateway and app request logs use paths or route
templates; the context query must stay out of logs, Web Vitals, and error
reports.
