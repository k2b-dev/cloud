---
title: Copy and paste Cloud resources
navTitle: Resource copy and paste
section: Platform services
order: 562
description: Preserve stable Cloud resource identity across application clipboard interactions.
tags: [capabilities, resources, clipboard, browser]
updated: 2026-10-27
---

# Copy and paste Cloud resources

Cloud applications can copy one `CloudResourceRef` with a machine-readable web
custom clipboard format and a normal plain-text fallback. A receiving Cloud
application can recognize the reference without inferring identity from prose.

The reference contains only the resource's qualified capability Type and
stable app-owned public ID. It is not a snapshot, permission, access token, or
instruction. The receiving application must resolve the current canonical
reader and the owning application must authorize every read normally. Read
[App capabilities](/en/docs/platform/capabilities#types-name-resources) first.

Capability results may enrich that bare identity as a `CloudResourceReference`
with `title`, `preview` and an opaque optional `revision` (1–512 characters).
The provider defines the revision; it grants no access. A revision-aware
consumer, such as `present({ref})`, rejects a different current revision.
Clipboard references remain bare identities and do not transport revisions.

A registered reader returns its matching reference and an `open` semantic link
to the normal authorized resource page. It may also return a `frame` link to
its own same-origin `PanelLayout` route. That route authorizes the person again
and owns its editor and actions. Cloud checks both reader links against that
provider's live registered route prefixes, after URL normalization. An external
or escaped route, or an unavailable registration, fails the reader response.
Hosts must never frame the normal shell page
as a fallback; without `frame`, show the summary and open the ordinary route
top-level. See [Provider resource pages](/en/docs/platform/panels#host-a-provider-owned-resource-page).

## Write a reference

Use the browser-only resource clipboard entry point:

```ts
import { cloudResourceClipboard } from "@k2b/cloud/browser/resource-clipboard";

await cloudResourceClipboard.write({
  cloudUrl,
  ref: { type: "inventory.item", id: item.id },
  fallbackText: new URL(`/app/inventory/items/${item.id}`, cloudUrl).href,
});
```

Read `cloudUrl` with `cloudOrigin()` from
`@k2b/cloud/browser/resource-links`. `Layout` and `AdminLayout` supply the
canonical public origin from Core's `app.url` through shell data; it is omitted
when unset. `MinimalLayout` does not install shell data, so its accessor
returns `null`. Check for `null` before copying a structured reference. Never
derive it from `window.location`: gateway aliases and another Cloud
installation may serve the same application route.

Cloud writes the versioned JSON representation as
`web application/vnd.k2b.cloud-resource-ref+json` and writes `fallbackText` as
`text/plain` in the same clipboard item. When the browser does not support web
custom formats, writing falls back to `text/plain`. Clipboard permission errors
still reject the operation so the UI can present honest feedback.

The version 1 custom representation contains exactly this JSON shape:

```json
{
  "version": 1,
  "cloudUrl": "https://cloud.example",
  "ref": {
    "type": "inventory.item",
    "id": "k3P9xQ"
  }
}
```

`cloudUrl` scopes the identity to one configured Cloud installation. A reader
accepts the structured reference only when it matches its own configured
`app.url`; cross-installation paste retains the normal URL fallback. Do not add
titles, resource URLs, snapshots, permissions, or reader names to this payload.
They either become stale or duplicate the live capability manifest. The
separate `text/plain` representation owns the human-usable fallback.

Solid islands can use the generic stdlib writer for transient success and
error state without creating an application-local timer:

```tsx
import { clipboard } from "@k2b/stdlib/solid";
import { cloudResourceClipboard } from "@k2b/cloud/browser/resource-clipboard";

const resourceCopy = clipboard.createWriter({
  write: cloudResourceClipboard.write,
  copiedFor: 1800,
});

await resourceCopy.copy({
  cloudUrl,
  ref: { type: "inventory.item", id: item.id },
  fallbackText: itemUrl,
});

resourceCopy.wasCopied(); // true only after a successful write
resourceCopy.error(); // the latest Clipboard API failure, if any
```

## Copy a reference as text

Where a person copies a resource to paste it elsewhere, name the action
**Copy Cloud ID** (or *Copy message Cloud ID* when one menu offers several) and
use the resource's permalink as `fallbackText`. The permalink is the plain-text
form of a Cloud resource reference. `/open/<type>/~<id>` resolves to the
resource's current reader link for everyone who may read it:

```ts
import { cloudResourceClipboard } from "@k2b/cloud/browser/resource-clipboard";

const ref = { type: "mail.message", id: message.id };
await cloudResourceClipboard.write({ cloudUrl, ref, fallbackText: cloudResourceClipboard.url(ref, cloudUrl) });
// fallbackText: "https://cloud.example/open/mail.message/~Ab12Cd"
```

An application that lets people paste a reference into a text field, or reads
one from an agent, parses that text with `parseUrl()`. It accepts the absolute
permalink of this Cloud or its root-relative path and returns `null` for
anything else, such as another installation's link, an application page, or a
query or fragment:

```ts
const ref = cloudResourceClipboard.parseUrl(input.value, cloudUrl);
// { type: "mail.message", id: "Ab12Cd" } or null
```

The same helpers are `formatCloudResourceUrl()` and `parseCloudResourceUrl()`
in `@k2b/cloud/contracts` for server code. `cld` prints the same text as
`permalink`. As with the structured format, the parsed reference establishes
identity only and grants no access.

## Read a reference

```ts
const ref = await cloudResourceClipboard.read(cloudUrl);
if (ref) await attachResource(ref);
```

`read()` uses the asynchronous Clipboard API. It returns `null` when the exact
custom format is absent or invalid. It never interprets the plain-text fallback
as identity. A paste surface may pass already-read `ClipboardItem` objects to
avoid a second read:

```ts
const ref = await cloudResourceClipboard.read(cloudUrl, items);
```

Use `parse()` and `serialize()` only when code already owns the raw custom
format payload. Parsing is strict, versioned, and bounded to 4 KiB.

## Recognize a resource during paste

Do not install a global paste interceptor. Resource-aware editors and pickers
should opt into recognition; ordinary text controls retain normal paste
behavior.

Prefer the synchronous `clipboardData` supplied by the user-initiated paste
event. Only prevent the default paste after the exact custom representation was
read and accepted for the configured Cloud URL. Normal text keeps the browser's
native cursor, selection, and undo behavior:

```ts
import { cloudResourceClipboard } from "@k2b/cloud/browser/resource-clipboard";

const onPaste = (event: ClipboardEvent) => {
  const clipboardData = event.clipboardData;
  if (!clipboardData?.types.includes(cloudResourceClipboard.webFormat)) return;
  const ref = cloudResourceClipboard.parse(
    clipboardData.getData(cloudResourceClipboard.webFormat),
    cloudUrl,
  );
  if (!ref) return;
  event.preventDefault();
  void attachResource(ref);
};
```

Browsers may omit custom representations from the paste event. Resource-aware
surfaces should therefore offer an explicit **Paste Cloud resource** action
that calls `read(cloudUrl)` from the user gesture. Do not invoke the
permission-controlled asynchronous read for every ordinary text paste.

Recognizing the payload establishes identity only. Treat it as untrusted input,
resolve the current canonical reader from the live manifest, and let the owning
application authorize the read. Never execute an Action merely because its
target appeared on the clipboard.

## Copy a Cloud ID

Give every resource with a reader a **Copy Cloud ID** entry in its detail panel and in its row or context menu. Put it with sharing and links, or at the end of the first group before any destructive action.
Agents and people copy the same identity there, and it pastes into every Cloud
surface that recognizes resources. Islands use the shared entry, which needs
no `cloudUrl` prop because the page shell carries the canonical Cloud origin:

```tsx
import { useCloudIdCopy } from "@k2b/cloud/browser/cloud-id";
import { DetailPanel } from "@k2b/ui";

const cloudId = useCloudIdCopy();

<DetailPanel.Header
  title={item.name}
  menu={[...itemActions(), ...cloudId.items({ type: "inventory.item", id: item.id })]}
  actions={closeButton}
/>;
```

The entry writes the structured reference and the resource's permalink
`/open/<type>/~<id>` as text, shows a toast, and on phones runs inside the tap
as the clipboard requires. The structured format needs code that loads once
the page is idle; a click before that copies the permalink text alone, which
every Cloud paste surface still recognizes. `items()` accepts several targets with their own labels, such as a message and its conversation. It returns an empty list without a configured Cloud URL. `section()` still wraps the actions in a separate section for existing callers. Use the ID the Type's reader accepts.

## Select a place for a panel

A registered resource page with a reader can supply the open detail
automatically. Use `Layout.context` for the working place and optional
details and `publishPageContext()` for updates inside an island. Share the
confirmed item first, then its containing resource when useful. The shell
handles provider consent. Each reader checks access again. See
[Panel page context](/en/docs/platform/panels#page-context).

## Recognize a pasted Cloud link

Use the browser helper when pasted text may be an ordinary application URL
or a resource permalink:

```ts
import { cloudOrigin, resolveCloudUrl } from "@k2b/cloud/browser/resource-links";

const origin = cloudOrigin(); // canonical public origin, or null
const resource = await resolveCloudUrl(pastedText, { signal });
if (resource) await attachResource(resource.ref);
```

`resolveCloudUrl(text, { signal? })` trims the text and accepts one URL token:
a root-relative path, or an absolute HTTP(S) URL on the canonical Cloud
origin. It rejects other text before sending a request. Application pages
must be [declared by their Type](/en/docs/platform/capabilities#declare-pages-for-pasted-links).
Permalinks use the existing `/open/<type>/~<encoded-id>` format.

The result is `{ ref, title, icon?, href }`: the current reader's matching ref
supplies its title and icon, with the Type's localized presentation as
fallback. `href` is the authorized reader's `open` link, falling back to
`edit`. Unsupported, ambiguous, missing, denied, unavailable, and invalid
results all return `null`. Cancellation also returns `null`.

Core exposes authenticated `POST /api/resources/resolve` with JSON `{ url }`
(a string of at most 8192 characters). Success returns the result above with
status 200; every resolution failure returns 404 with
`{ "error": "Resource not found" }`. This read-only POST accepts OAuth read
scope. Authentication failures retain the normal Core authentication response.
Foreign origins never invoke an application; the reader authorizes every
candidate under the caller's authority.

If you have only the type of an object,
`GET /api/resources/types/<type>/service-accounts` answers where its application manages
[service accounts](/en/docs/identity/resource-api-keys#the-routes).

Server code can call `resolveCloudResourceUrl({ url, request, authority,
locale? })` from `@k2b/cloud/api` for the same result or `null`. Agents and
scripts can run `cld capabilities resolve <url>`; its text, JSON, and JSONL
output include the ref, title, and an absolute `permalink` on the selected
profile's server.

### Turn a pasted link into a reference

In a text field or editor where a reference is better than a raw link, let the
browser paste the text as usual and replace the link once Cloud recognizes it.
`pastedCloudLink(event)` returns the pasted text only when it is exactly one
absolute URL on this Cloud, and `null` for other text, other origins, and a
paste as plain text (Ctrl+Shift+V, or Cmd+Shift+V on a Mac):

```ts
import { pastedCloudLink, resolveCloudUrl } from "@k2b/cloud/browser/resource-links";
import { cloudResourceHref } from "@k2b/cloud/contracts";

editor.addEventListener("paste", (event) => {
  const link = pastedCloudLink(event);
  if (!link) return;
  void resolveCloudUrl(link).then((resource) => {
    if (resource) replacePastedText(link, `[${resource.title}](${cloudResourceHref(resource.ref)})`);
  });
});
```

Replace the link only where it still stands, as a separate edit, so undo
brings back the plain link. An unknown or unreadable link stays text, and so
does a link inside code or a Markdown link destination. Assistant's composer
turns a recognized link into a resource reference with its title, and the
Notebooks editor turns it into a link with the title; a note becomes a
`note://` link.
