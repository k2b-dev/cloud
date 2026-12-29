---
title: Offer and choose files across applications
navTitle: File providers
section: Platform services
order: 558
description: Let people add files from any Cloud application with one window, save copies into applications such as Files, and implement the file-provider contract so your application can offer its files.
tags: [capabilities, files, contracts, streams, upload]
updated: 2026-12-27
---

# Offer and choose files across applications

A file provider lets other applications work with the files your application
stores. A consumer browses your folders, opens a file, and, if you allow it,
saves a new file into a folder. Any application that publishes a compatible
declaration becomes a provider, with the same contract and no special
treatment. Files is one.

Most applications only consume: their upload action calls `chooseFiles()` and
people add files from this device or from any provider, and their download
action gets a **Save to Files** beside it through `saveFiles()`. Implement the
contract when your application stores files that people want to use
elsewhere.

The contract is a set of schemas exported from `@k2b/cloud/contracts`, built
from ordinary [capabilities](/en/docs/platform/capabilities) and
[binary streams](/en/docs/platform/capabilities#binary-streams). Your
application keeps its own identifiers, permissions, storage, and routes.

## Add files from providers

Call `chooseFiles()` from `@k2b/cloud/browser/files` in the click or key
handler of your upload action, and pass the result to the upload path you
already have:

```ts
import { chooseFiles } from "@k2b/cloud/browser/files";

const MAX_DRAFT_BYTES = 100 * 1024 * 1024;

const attach = async () => {
  const files = await chooseFiles({ multiple: true, maxFiles: 20, maxTotalBytes: MAX_DRAFT_BYTES });
  if (files.length > 0) await uploadAttachments(files);
};
```

It resolves ordinary `File` objects with name, type, size, and modification
time, or `[]` when the person cancels. A provider file's name is cleaned and
its type is what its first bytes prove (see **Reads** below). Your limits, progress display,
permission checks, and scans keep working on them unchanged. Mail drafts,
Spaces task media, Notebooks attachments, and Assistant chats and Projects
attach files this way.

Importing the file controls or rendering a save label does not discover
providers. Discovery starts with the first choose or save action. The window
opens at once and shows what it knows. If discovery fails, it says so with
**Try again**; people can still choose a file from this device or cancel. The
successful list is shared by choosing and saving for this document.

- **No providers already known:** it opens the device's file dialog
  directly, as an `<input type="file">` would. That dialog needs the user activation of the
  click, so do not `await` anything before calling it. A visitor whom the
  capability catalog refuses, such as someone on a public page, has no
  providers either. On the first action, the window stays open after an empty
  or refused answer and offers the files of this device; its button opens the
  device's dialog from that new click. A refused answer is not kept: the next
  call asks the catalog again, so a session renewed in the meantime finds its
  providers.
- **With providers:** it opens one window for all of them. A sidebar lists
  **From this device**, **Recent**, and one group per application with its
  places, which are the folders of its root page. The groups follow the
  person's app bar. **Recent** mixes the newest files of every provider that
  offers them. One search field asks every provider. See the
  [file chooser](/en/ui/cloud/file-chooser) for the presentation.
- **Every provider answers for itself:** the window asks all of them at the
  same time. One that has not answered after 10 seconds, or fails, is marked
  **Not responding** in its own group, with **Try again**. The others work.
  An answer that arrives later moves nothing that is already on the screen.
- **What the browser remembers:** the view (tiles or list), the opened
  groups, the last three folders someone took a file from, and the last known
  places and recent files of each provider. This stays in the browser under
  the signed-in person and is removed when they sign out. It is shown until
  the providers answer. It is never access: the provider authorizes every
  folder and file again, and a folder that is gone leaves the list. What a
  provider answered for a `context` is not kept, neither its places nor its
  recent files. Before the window shows or keeps any of this, it asks the
  server whose session it is.
- **When someone else signs in** or the person signs out while the window is
  open, the window closes and the call resolves `[]`. A short message says why,
  and that the files can be chosen again. The next call opens a window for
  whoever is signed in then, with their applications. The window asks the
  server whose session it is after each answer of a provider, when the person
  comes back to **Recent**, to a folder, or to the browser tab, and after
  **Add**, while the files are still being read. A longer transfer is checked
  once more before the files are handed over, and a sign-out in another tab
  closes the window at once. So a call never resolves with provider files of
  two people. If the server cannot say who is signed in, **Add** says so,
  offers **Try again**, and hands nothing over. On a page that names no person,
  such as one of the phone app, the window belongs to the first person the
  server names. Until then it lists no providers, and only files from this
  device are possible.
- **`accept`** (`<input accept>` syntax) limits what can be chosen. Provider
  files that do not match are shown disabled with the reason. If you accept
  only pictures, other files are left out and counted instead.
- **`maxBytes`** is the largest single file you take from a provider. The
  provider's read limit applies as well; Files reads up to 50 MiB.
- **`maxFiles`** and **`maxTotalBytes`** bound one choice, for example the
  attachments a draft can still take and its attachment limit. They count
  over all providers together. Above them, **Add** stays disabled and the
  window says why; it never leaves files out by itself. A single file above
  `maxTotalBytes` is shown disabled like one above `maxBytes`. Without them,
  only the limit per file applies. The window shows the limits you pass. The
  same limits apply to files picked, dropped, or pasted from this device: the
  window stays open and says why, and without
  providers, where the device's dialog opens directly, it resolves `[]` and a
  toast says why. `accept` and your own upload checks still apply.
- **`multiple`** allows several files; it defaults to `false`. **`signal`**
  closes the window, or stops waiting for the device's dialog, and resolves
  `[]`.
- **`context`** tells supporting providers what the person is working on:
  `{ refs: [{ type: "customers.customer", id: "c1" }] }`. Pass an object or an
  async function `(signal) => Promise<FileProviderContext>`. The function runs
  once when the window opens and a provider supports it. If it cannot
  determine the context, it should reject instead of returning empty refs. The
  provider's group then says **Not responding**, and **Try again** runs the
  function again.
  The window drops invalid and duplicate refs (same type and ID), keeping the
  first 20. Only providers whose `list` explicitly accepts compatible `context`
  receive it; other providers keep listing as before. Refs are hints, never
  access. Pass **`noMatchingFiles`** to title an empty provider root that
  received context, for example "No matching files for these recipients".
  The other applications stay beside it.
- **Reads** run through the provider's read stream on the same-origin gateway
  path, at most three at a time, with progress per file. **Cancel** stops
  them, and closing the dialog aborts every request and drops what was read.
  Each read checks the file's current size and type again before any byte
  moves, and a body that differs from the announced size fails instead of
  arriving cut off. The chosen files stay in browser memory until your upload
  has read them, at most `maxTotalBytes` together.
- **Names and types:** a provider's names are cleaned when listed and when
  read: control characters, `/`, `\`, and bidi controls (U+061C, U+200E,
  U+200F, U+202A to U+202E, U+2066 to U+2069) are removed, so
  `invoice\u202Efdp.exe` stays `invoicefdp.exe`. A name keeps at most 255
  UTF-8 bytes and its extension. The provider's media type is only a hint.
  For images, PDF, audio, video, and ZIP or Office files the first bytes
  decide: a claim they fit stays, another proven type replaces it, and bytes
  that prove nothing give `application/octet-stream`. Active content (HTML,
  XML, SVG, scripts), claimed or named, becomes `application/octet-stream`
  unless `accept` names that type or extension explicitly. Other types, such
  as `text/plain`, `text/csv`, `text/markdown`, or `application/json`, keep the
  declared type. When `accept` names images, PDF, audio, or video, only bytes
  that prove a matching type pass; other tokens, such as `.docx` or `text/*`,
  take a file by its name or type. Serve stored files with
  `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff` as
  for any upload.
- **The large view** is the [`Lightbox`](/en/ui/content/media#lightbox). It
  reads a file through the provider's read stream when someone opens it. The
  same limits, `accept` and type checks apply. It shows text, Markdown, code,
  CSV, TSV, XLSX, PDFs, raster images, audio and video. Blocked files and SVGs
  stay unread. **Add** reuses what the large view read when it still has the
  listed size; otherwise it reads the file again within the choice's limits.
- **A provider that is gone:** when a provider's root answers 403 or 404, its
  group leaves the sidebar. A folder that answers 403 or 404 shows the reason
  and the way back.
- **Access:** every folder page and every read is an ordinary capability
  call as the signed-in person; the provider authorizes each one, and Cloud
  records it like any other call. Showing a provider is not a grant.

A chosen file is a copy. `chooseFiles()` does not return where it came from,
and later changes in the provider do not reach your copy. Keep one upload
action: do not add a second "From Cloud" button next to it.

### Use it with the dropzone and chat composer

`FileDropzone` and `Chat.Composer` open the device's file dialog by default.
Pass `chooseFiles` as their `choose` function, and their click or **Attach
files** goes through the same window while drops and pasted files keep their
path:

```tsx
import { chooseFiles } from "@k2b/cloud/browser/files";
import { Chat, FileDropzone } from "@k2b/ui";

<FileDropzone choose={() => chooseFiles({ multiple: true })} onDrop={(files) => void uploadAttachments(files)} />;

<Chat.Composer
  {...composerProps}
  fileSelection={{ choose: () => chooseFiles({ multiple: true }), onSelect: addFiles }}
/>;
```

Both call `choose` inside the click or menu activation, so the device's dialog
still opens directly when an earlier file action found no providers.
On the first action, the window opens while providers load. When a dialog
holds the dropzone, the window opens over it by default. In a v2
`SettingsDialog`, pass `openDetail: settings.openDetail` to `chooseFiles`.
The files then replace the current panel inside the same window. Picking
files or cancelling restores the panel and its focus.

### Take dropped files too

Wherever your upload action lives, let people drop files from their computer
on the same area. Render
[`FileDropTarget`](/en/ui/input/file-drop-target) from `@k2b/ui` in the page,
detail panel, or dialog and pass dropped files to the same upload path:

```tsx
import { FileDropTarget } from "@k2b/ui";

<FileDropTarget
  label={t().dropToAttach}
  accept={ATTACHMENT_TYPES}
  disabled={!canAttach()}
  onDrop={(files) => void uploadAttachments(files)}
/>;
```

The whole workspace main area, detail panel, or dialog around it becomes the
target, never the sidebar, and a calm overlay says what dropping does. A more
specific target inside, such as a folder row, wins under the pointer. While the
window is open it takes dropped files itself, like files picked from this
device, and the page behind it does not. Keep the upload button; dropping
needs a pointer.

## Preview files

Use `Lightbox` from `@k2b/ui/v2` to preview an attachment or a file from
a provider. Keep each file's item stable so the reader can return to the
same PDF page and zoom level. Pass the loader's abort signal to `fetch`.
The provider checks access each time it serves the file.

For the [small viewer](/en/ui/content/media#lightbox), call
`const viewer = createSmallViewer(item)` from `@k2b/cloud/browser/files`.
Have the accessor return a stable `LightboxItem` for each revision or `undefined` for no
selection. Render `<viewer.Expand />` in the head and `<viewer.Preview />`
in the space reserved for the file. The second argument sets the delay
before reading in milliseconds (150 by default). If an existing gallery
owns the large view, render `SmallViewer` with `item`, `onOpen` and
`onPageChange` and pass the current page to the gallery.

If your application makes a file again while it shows, such as the PDF of
a draft, give the item of every version the same `stateOf`, for example
`draft:42`. The small and the large view then keep the page, the place, and
the zoom level until the new version is drawn, and the large view stays
open. `Expand` keeps its place for all versions of a file, because the large
view returns the focus to it. While there is nothing to open, for example
after a failure, pass it a `reason`. The button is then switched off and says
why. If someone opens the large view while a new version loads, it starts
with the version in the small one. Return the new item as soon as your
application starts to make the file, and let its `src` wait for the result:
both views then show that a newer version is on its way, and an error with
**Try again** if it fails. Without `stateOf`, a new item is another file: the small view starts on
its first page and the large view closes.
[Preview a draft](/en/ui/content/media#preview-a-draft) shows an example.

For an overlay, mount the viewer when the reader opens a file and remove
it in `onClose`. Use `renderers={lightboxRenderers}` from `@k2b/ui` on
Cloud pages that preview text, Markdown, or code. A PDF-only view can
pass `renderers={null}`. Keep dedicated editors for files people can edit.

## Save files into providers

Where your application offers a download, offer to save a copy into a
provider too. `saveFiles()` from `@k2b/cloud/browser/files` opens one dialog
in which people pick an application that stores files and one of its
folders. Pass each file's name and its bytes, or a same-origin URL that the
page can read with its session, usually your own download route:

```tsx
import { SaveFilesButton } from "@k2b/cloud/browser/files";
import { IconButtonLink } from "@k2b/ui";

const downloadHref = `/api/archive/documents/${document.id}/content`;

<>
  <SaveFilesButton
    size="sm"
    files={() => [{ name: document.filename, content: downloadHref, mediaType: document.mediaType, size: document.size }]}
  />
  <IconButtonLink size="sm" href={downloadHref} download={document.filename} label={t().download}>
    <i class="ti ti-download" aria-hidden="true" />
  </IconButtonLink>
</>;
```

`SaveFilesButton` is an `IconButton` that calls `saveFiles(files())` and
takes the props of `IconButton`. Its label and tooltip say **Save
report.pdf to Files** once the page knows that Files is the one
application that stores files, and **Save report.pdf to…** before that or
when there are several. With `all`, it says **Save all to Files**, for a list
such as the attachments of a message. In a menu or a lightbox, use
`saveFilesLabel(locale)` and `SAVE_FILES_ICON` and call `saveFiles()` from
the action:

```ts
import { SAVE_FILES_ICON, saveFiles, saveFilesLabel } from "@k2b/cloud/browser/files";

const menu = [
  { icon: "ti ti-download", label: t().download, action: download },
  { icon: SAVE_FILES_ICON, label: saveFilesLabel(locale()), action: () => void saveFiles([source]) },
];
```

Mail attachments, one or all of a message and each in the details panel,
Spaces task media, Notebooks attachments, Grids base exports, and Assistant
chat and Project files save this way.

- **Where:** the dialog lists every provider
  whose `save` passes `fileProviderIssues` on the left. It opens in the
  first, such as Files; with none, it says calmly that no application can
  store files and points to the download. When the catalog refused the page earlier, such as
  during a session renewal, the dialog asks it again. Inside a provider,
  people browse folders page by page and filter them by name. Files are listed so
  that taken names are visible, but only folders open. **Save** is enabled in a folder whose page reports
  `writable`; a provider's root is never a target.
- **Content:** a `Blob` is saved as it is. A URL is read only after the
  person chose a folder and pressed **Save**. Pass `size` when you know it: a
  file above the provider's write limit is then refused before it downloads.
  Without it, a `content-length` above the limit or a body that grows past it
  stops the read. Files takes up to 50 MiB. At most two files are read and
  saved at once, so the browser holds at most two of them.
  Path separators, control characters, and bidi controls never reach a
  saved name.
- **Names:** path separators and control characters in `name` become `_`.
  Saving never replaces a file. When the name is taken, that file asks for
  another name, prefilled as `Report (2).pdf`; the other files continue.
- **Transfer:** each file is created through the provider's `save` Action
  with an idempotency key for its name and folder, then its bytes go through
  the write stream with progress. A double click or a retry never creates a
  second file. A write whose answer was lost, or that Core answers with 499,
  502, or 504 because the transfer broke off, is checked through the
  stream's status before it fails. **Cancel**, Escape, or `signal` stops what
  is still running and aborts its stream; files saved before stay saved.
- **Failures:** each file says why it failed: too large, not readable from
  your URL, no permission to save in the folder, or offline. **Save** tries
  the failed files again. A file whose provider never opened a stream gets a
  new idempotency key, because no byte was sent; one with a stream keeps its
  key, so the provider can return a file it already created.
- **Confirmation:** when the dialog closes after saving, a confirmation names
  the file or the number of files and links to the provider's `open` link,
  for example **Show in Files**. `saveFiles()` resolves once the stopped
  transfers settled, with the saved files as `{ name, app, href? }`, including
  one whose receipt arrived as the dialog closed, or `[]` when nothing was
  saved.
- **Access:** every call runs as the signed-in person, and the provider
  authorizes each one again. A folder that is listed or `writable` is not a
  grant.

A saved file is a copy. Later changes in your application do not reach it.

## Functions

| Function | Kind | Input schema | Result schema | Stream | Files ID |
| --- | --- | --- | --- | --- | --- |
| `list` | Query | `FileProviderListInputSchema` or `FileProviderContextListInputSchema` | `FileProviderListDataSchema` | none | `provider.list` |
| `read` | Query | `FileProviderReadInputSchema` | `FileProviderReadDataSchema` | read | `content.read` |
| `save` | Action, optional | `FileProviderSaveInputSchema` | `FileProviderSaveDataSchema` | write | `provider.save` |

`fileProvider` bundles the kind, stream direction, and schemas of each
function, and `FILE_PROVIDER_FUNCTIONS` lists their names. `save` must declare
`idempotency: "required"`, as every write stream must.

- **`list`** returns one page of a folder: `writable`, up to 100 `items`, and
  `next`. Without `parent`, it returns your root. Folders may be virtual: Files
  shows a person's storage bases as root folders. `query` filters names inside
  the folder; `limit` is 1 to 100 and defaults to 50. `cursor` continues from
  the previous page; send it with the same `parent`, `query`, `limit`, and
  optional `context` and `scope`. A provider may reject a cursor with other
  values; Files answers `409 cursor_invalid`. A provider that can search
  below a folder accepts `scope: "tree"`; see **Search below a folder**. A
  provider that knows the newest files accepts `recent: true`; see **Offer
  places, recent files, and pictures**.
- **Entries** are `folder` or `file`, with an opaque `id` of up to 2,048
  characters and a `name`. Files also carry `size` and may carry `mediaType`.
  Both kinds may carry `updatedAt`, a Tabler `icon` class, and up to three
  display `tags` of up to 40 characters with an optional `tone`. Tags describe
  an entry; they do not filter or grant anything. A page may set `incomplete`
  when a tree search left out folders it could not search (see **Search below
  a folder**). A tree-search hit may carry
  `location`, up to 1,024 characters: the folders between the searched folder
  and the hit as people read them, for example `Team / Reports`. Consumers
  show it as text, cleaned of control and bidi characters. Entries may also
  name a picture in `thumbnailHref` and one short line in `detail`.
- **`read`** takes a file `id` from `list` and returns a read stream. Report
  the file's media type in the stream descriptor.
- **`save`** takes a `parent` folder `id`, a single file `name`, a
  `mediaType`, and the exact `size`, and returns a write stream. It only
  creates files: when the name exists, fail with status `409` and the code
  `FILE_PROVIDER_NAME_CONFLICT` (`FILE_NAME_CONFLICT`), from the Action or from
  the stream's `write` or `status`. Consumers ask for another name only on
  this code. Every other failure keeps its own code, even with status `409`,
  for example when storage is full. The completed write returns
  `{ file: { id, name, size } }`; the call that opens the stream has no file
  yet. Return an `open` link with it: the confirmation of `saveFiles()` links
  there.

## Implement a provider

Choose your own capability IDs and declare them in `fileProvider`. Reusing the
contract schemas is the simplest compatible choice:

```ts
import { defineCapabilities } from "@k2b/cloud";
import {
  FileProviderListDataSchema,
  FileProviderListInputSchema,
  FileProviderReadInputSchema,
  FileProviderSaveDataSchema,
  FileProviderSaveInputSchema,
} from "@k2b/cloud/contracts";
import { ok } from "@k2b/stdlib";
import { z } from "zod";

const MAX_BYTES = 25 * 1024 * 1024;

export const archiveCapabilities = defineCapabilities({
  protocolVersion: 2,
  queries: {
    "folder.list": {
      title: "Browse archived documents",
      description: "List one folder of archived documents the caller can read.",
      input: FileProviderListInputSchema,
      data: FileProviderListDataSchema,
      openWorld: false,
      run: async (input, context) => ok({ data: await listReadableFolder(context.accessSubject, input) }),
    },
    "document.read": {
      title: "Read archived document",
      description: "Open one archived document as a binary stream.",
      input: FileProviderReadInputSchema,
      data: z.object({ id: z.string() }).strict(),
      openWorld: false,
      stream: {
        direction: "read",
        maxBytes: MAX_BYTES,
        read: async (stream, context) => openDocument(context.accessSubject, stream.id),
      },
      run: async ({ id }, context) => ok(await describeDocument(context.accessSubject, id)),
    },
  },
  actions: {
    "document.save": {
      title: "Archive a new document",
      description: "Create one new document in a writable folder; an existing name fails with FILE_NAME_CONFLICT.",
      input: FileProviderSaveInputSchema,
      data: FileProviderSaveDataSchema,
      destructive: false,
      openWorld: false,
      idempotency: "required",
      stream: {
        direction: "write",
        maxBytes: MAX_BYTES,
        write: async (stream, body, context) => storeDocument(context.accessSubject, stream, body),
        status: async (stream, context) => documentUploadStatus(context.accessSubject, stream),
        abort: async (stream, context) => abortDocumentUpload(context.accessSubject, stream),
      },
      run: async (input, context) => ok(await reserveDocument(context.accessSubject, input, context.idempotencyKey)),
    },
  },
  fileProvider: { list: "folder.list", read: "document.read", save: "document.save" },
});
```

The undeclared functions stand for your own permission-aware service code.
`describeDocument` returns `{ data, stream }` with the descriptor of the
document's current revision; `reserveDocument` returns `{ data: {}, stream }`
for a durable upload reservation. When the name exists, `reserveDocument` and
`storeDocument` throw
`{ code: FILE_PROVIDER_NAME_CONFLICT, message, status: 409 }`. Follow
[Binary streams](/en/docs/platform/capabilities#binary-streams) for
descriptors, receipts, and recovery.

Omit `save` from `fileProvider` for a read-only provider. One application has
one provider; offer several roots as virtual folders instead.

### Name the source

File dialogs show a provider under its application's name and icon. When
your files are better known by another name, such as a scan inbox inside a
warehouse application, declare `title` and `icon` in `fileProvider`:

```ts
defineCapabilities({
  // …queries as above
  fileProvider: { list: "folder.list", read: "document.read", title: "Scanner", icon: "ti ti-scan" },
  presentation: { baseLocale: "en", translations: { de: { fileProvider: { title: "Scanner" } } } },
});
```

- `title` has 1 to 80 characters in the presentation's base locale.
  Translate it in `presentation.translations[locale].fileProvider.title`;
  Core localizes it for the request locale like your other presentation. A
  translation without a base `title` fails at start.
- `icon` is a Tabler class of up to 120 characters, such as `ti ti-scan`.
  Dialogs show only a valid `ti ti-…` class and otherwise the application's
  icon.
- Both are optional and change nothing else: the provider keeps one
  declaration, its permissions, and its folders. Without them, a manifest
  keeps its earlier shape and hash.

Keep these rules in every call:

- Authorize each call with the caller's own access. Listing a folder is not a
  grant, and an `id` is not one either; a consumer may hold an `id` it can no
  longer use. Answer `404` or `403` as for any other resource.
- List only entries the caller can open. Report `writable` for the folder from
  the caller's current permission; `save` still checks it again.
- Keep identifiers and cursors opaque. A page may be short or empty and still
  continue while `next` is set; return `next: null` on the last page. Also
  return the capability envelope `page: capabilityPage(next)` on every page.
- Fail when storage cannot be reached, for example with `503`. Never answer
  an outage with an empty or shorter page; it looks like lost files.
- Bound `maxBytes` by what you can serve. Consumers combine it with their own
  limit, and Core rejects larger transfers.
- Make `save` idempotent per key: a retry with the same key returns the same
  transfer, never a second file and never a conflict with itself.

## Search below a folder

The search of the window asks every provider. Yours can find names in every
folder, as Files does. Use `FileProviderTreeListInputSchema` as your list Query's
input to accept `scope`:

```ts
import { FileProviderListDataSchema, FileProviderTreeListInputSchema } from "@k2b/cloud/contracts";

"folder.list": {
  title: "Browse archived documents",
  description: "List one folder, or with query and scope tree, find names below it with their location.",
  input: FileProviderTreeListInputSchema,
  data: FileProviderListDataSchema,
  openWorld: false,
  run: async (input, context) => ok({ data: await listOrSearch(context.accessSubject, input) }),
},
```

- `scope: "tree"` comes only with a `query`. Return the matching entries in
  `parent` and every folder below it, folders and files, best matches first,
  each with its `location` below `parent`. Without `parent`, search your
  root as you choose; Files walks every storage base of the person, one
  search page per call.
- `scope: "folder"`, or no `scope`, filters inside `parent` only, as before.
- Keep pages bounded like any other: up to `limit` entries, `next` until the
  last page, and the same `scope` with every cursor. Fail rather than answer
  an outage or a cut-off search with an empty page.
- Authorize every hit as for listing: list only entries the caller can open,
  and never let a hit's `location` reveal a folder the caller cannot read.
- When you cannot search part of the tree, such as an unreadable folder
  below, answer what you can and set `incomplete: true` on the page; never
  answer 403 or 404 for it, which consumers read as lost access. Only a
  listing without `query` that answers 403 or 404 means the folder or the
  provider is gone. Consumers keep the note once any page of a search sets
  it; the window keeps the hits and says that your application could not search
  some folders, without an error.
- Files searches as the person's Unix identity, and Filegate refuses such a
  tree search as a whole when any folder below is unreadable, even one that
  would not match. Files then filters names inside `parent` only
  (`incomplete: true` on every page), and at the root it leaves out a base
  whose tree is refused and continues with the next.
- `writable` still describes `parent`.

Consumers check `fileProviderSearchesTree(manifest)` before they send
`scope`; like context support, it reads an explicitly named, compatible
`scope` property from the list input. For another provider,
the window searches one folder, the open one or its first place, and says so:
"Archive searches only “2026”, not its subfolders." It asks after 200 ms and
stops a request that is still running when the person types again. A provider can accept both `context` and `scope`
with an input that extends both schemas.

## Offer places, recent files, and pictures

The window that adds files can use four more things from your application.
All four are optional. A provider without them stays valid and works as
before.

| Part | Where you declare it | Without it |
| --- | --- | --- |
| Places | The folders of your root page | Your group shows only **All files**, the files of your root |
| Recent files | `recent` in the input of `list` | Your files are missing in **Recent** |
| Picture | `thumbnailHref` in an entry | The entry shows a sheet with the kind of file |
| Short line | `detail` in an entry | The entry shows only its name, size, and time |

Places need no declaration. The folders that your root page returns, the page
without `parent`, are the places of your source. A window shows them in your
order, with the `name` and `icon` of each folder. Put the folder that most
people need first: a group shows as many places as fit, at least three, and
the rest behind **Show all**. Files that lie directly in your root are behind
one more place in front of your folders, **All files**. There is no second list
to fill.

Declare the other parts with the schemas of the contract:

```ts
import { FileProviderPreviewListDataSchema, FileProviderRecentListInputSchema } from "@k2b/cloud/contracts";

"folder.list": {
  title: "Browse archived documents",
  description: "List one folder, or with recent, the newest documents of all folders.",
  input: FileProviderRecentListInputSchema,
  data: FileProviderPreviewListDataSchema,
  openWorld: false,
  run: async (input, context) => ok({ data: await listDocuments(context.accessSubject, input) }),
},
```

**Recent files.** A consumer sends `recent: true` without `parent` and
without `query`, and continues with `cursor` and the same `recent`. Answer an
ordinary page of files from all your folders:

- Return files only, each with `updatedAt`, newest `updatedAt` first.
- `updatedAt` is the time when the person last used the file. If your
  application does not know that, use the best time it has, such as the last
  change or the arrival of the file.
- List only files that the caller can open, as in every folder.
- Keep the order total, for example by time and then by ID. Files of the same
  moment must not repeat or disappear between two pages.

Consumers check `fileProviderListsRecent(manifest)` before they send `recent`.
Like `scope`, the property must be named in the list input. An open input
object does not opt in. A provider can accept `context`, `scope`, and `recent`
with one input that extends the schemas.

**Picture.** `thumbnailHref` is the address of a small picture of the entry, up
to 2,048 characters. The consumer loads it as the signed-in person, so your
route checks access again. Name it only for entries where the route answers
with a picture. The address is input from another application, and
`@k2b/cloud/browser` accepts only a path of the same Cloud that:

- begins with `/api/<your app ID>/`, `/app/<your app ID>/`, or
  `/public/<your app ID>/`, and names something below it;
- is written as the browser sends it, with ASCII characters only, no space, no
  backslash, no `.` or `..` segment, and no `#`;
- hides no `.`, `/`, `\`, `%`, or control character behind an escape such as
  `%2e` or `%2F` in the path. The query may contain any escape.

An address that breaks a rule drops the picture. The entry stays. If a file
name can contain such characters, put it in the query or use the file's ID.

**Short line.** `detail` is one line of plain text in the language of the
request, up to 255 characters, for example the sender or the author. Consumers
show it as text on one line and remove control and bidi characters. A line
that is too long is left out, so shorten it yourself.

## Offer matching files

Use `FileProviderContextListInputSchema` as your list Query's input to accept
caller context. Keep your existing `fileProvider` declaration and read Query;
only the list input changes:

```ts
import { defineCapabilities } from "@k2b/cloud";
import { FileProviderContextListInputSchema, FileProviderListDataSchema } from "@k2b/cloud/contracts";
import { ok } from "@k2b/stdlib";

export const invoiceCapabilities = defineCapabilities({
  protocolVersion: 2,
  queries: {
    "invoice.list": {
      title: "Browse invoices",
      description: "List the invoices the caller can read, only those of the customers in the caller's context.",
      input: FileProviderContextListInputSchema,
      data: FileProviderListDataSchema,
      openWorld: false,
      run: async (input, context) => ok({ data: await listReadableInvoices(context.accessSubject, input) }),
    },
    "invoice.read": { /* read Query with a read stream, as above */ },
  },
  fileProvider: { list: "invoice.list", read: "invoice.read" },
});
```

`listReadableInvoices` stands for your own permission-aware service.
`input.context?.refs` contains resource references such as
`{ type: "customers.customer", id: "c1" }`. These may name another app's
resource types, for example the contacts a mail goes to.

Your provider decides how to use these hints. An invoice provider can show only
invoices for matching customers and nothing without a matching customer. An
empty `refs` array means the caller supplied context but nothing matched.
The files of your root are one click away under **All files**, which is the
first place of your group whenever a consumer passes `context`. When the root
has no files or further pages, the window says "There is no matching file
here." or shows the caller's `noMatchingFiles`. Empty subfolders still say
"This folder is empty". Keep the context unchanged across cursor pages.
Files does not accept context and keeps its ordinary folder browsing.

Refs are hints, never permissions or proof. Authorize every list and read call
with the signed-in caller's own access. Never reveal a resource or widen access
because its ref was supplied, and never trust a ref as proof of access.

## Understand compatibility

Your application checks the declaration when it starts. `app.start()` fails
when a named capability is missing or does not match its function, for
example a `read` Query without a read stream. Core runs the same check when it
reads your live manifest. If it fails there, Core ignores the declaration,
logs `Ignored a file provider that does not match the file-provider contract`
once per manifest, and keeps your other capabilities available.

A capability is compatible when:

- **Kind and stream.** `list` and `read` are Queries; `save` is an Action that
  requires an idempotency key. `read` declares a read stream, `save` a write
  stream, and `list` no stream. Stream sizes are not compared.
- **Input.** Your input accepts everything the contract may send, with the
  same rules as the [contact directory](/en/docs/platform/contact-directory#understand-compatibility):
  string syntax stays yours, but required fields, numeric bounds, and closed
  objects must fit the contract.
- **Result.** Every result you can return satisfies the contract data schema.
  Extra fields and narrower types are fine, and literal values must lie within
  the contract's bounds.

Context support is read from the list input schema. `fileProviderAcceptsContext`
checks that it explicitly names `context` and accepts the context list contract;
a loose object that only allows extra properties does not opt in. The base
`fileProviderIssues` check stays unchanged.

The optional parts have their own check, `fileProviderOptionIssues`. It reads
`recent`, `thumbnailHref`, and `detail` where you name them. A wrong part never
stops your application: `app.start()` runs the check after `fileProviderIssues`,
writes one warning to the log, and goes on. The warning says that the
application starts without this part, names the field, for example
`list (folder.list) $.items[].detail: must be at most 255 characters`, and says
when you have to change something. Your provider stays available without that
part. A consumer does not send `recent`, and it leaves `thumbnailHref` or
`detail` out of every entry. The entries themselves stay. A consumer uses
`thumbnailHref` and `detail` only when your schema names them;
`fileProviderEntryParts` returns the parts it uses.

Test a declaration with the same function Cloud uses:

```ts
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import { fileProviderIssues } from "@k2b/cloud/contracts";

const manifest = compileCapabilityManifest("archive", archiveCapabilities);

// An empty list means the declaration is valid.
const issues = fileProviderIssues(manifest);
```

Each issue names the `function`, the `localId` it points to, and the same
`code`, `path`, and `message` as `capabilityContractIssues`.

## Find providers

Every live application whose manifest in the capability catalog
(`GET /api/capabilities/v1/catalog`) has `fileProvider` is a provider. There is
no separate registration, route, or setting. The declaration names the local
IDs to call; invoke them through the ordinary capability client and stream
transfer.

`chooseFiles()` and `saveFiles()` do this for you. The page reads every
catalog page while the browser is idle and keeps the applications whose
`list` and `read` pass `fileProviderIssues`; saving also needs a `save` that
passes. Each dialog shows the kept list at once and reads the catalog once
more behind it, so a new or removed provider shows up without a reload; a
failed refresh keeps the list. If the list is not known yet when someone
clicks, the window opens at once and says that it looks for applications with
files. A failed catalog read shows **Try again** instead of an empty list.

## Roll out a provider

Adding context, tree-search, or recent-files support needs no catalog-reader
update: they are declared in the list input, with no new field in
`fileProvider`. Older consumers keep listing the provider without them.
Consumers use `fileProviderAcceptsContext`, `fileProviderSearchesTree`, and
`fileProviderListsRecent` before sending `context`, `scope`, or `recent`.

`thumbnailHref` and `detail` need no update either. An older Core or consumer
accepts entries with them and ignores them.

Check the names before you update `@k2b/cloud`: your entries may already have a
field named `thumbnailHref` or `detail`, or your list input a field named
`recent`, with another meaning. Cloud uses a field with one of these names as
soon as it fits the contract. It does not have to look the same. `thumbnailHref`
and `detail` fit when the contract allows every value that your schema allows,
and `recent` fits when your schema accepts `true`. There is no warning, because
Cloud cannot know what the field means to you. These fields fit, for example:

- `recent: z.boolean().optional()`. Cloud may send `recent: true` to ask for the
  newest files.
- `detail: z.enum(["draft", "final"])`, or a `detail` of at most 80 characters.
  The value becomes the short line, visible to everyone who sees the entry.

Rename a field that fits but means something else. The file chooser does not send
`recent` or show short lines and pictures yet, but it is planned.

A field that does not fit, for example a `detail` that is an object or a text
without a maximum length, needs no change. Your application starts and writes the
warning above, and consumers do not use the field.

`title` and `icon` are new fields in `fileProvider`. A catalog reader from a
release before them leaves out a declaration that carries them, so the
provider disappears from that reader's dialogs while your other capabilities
stay. Update Core and the other catalog readers, as listed below, before you
declare them.

`fileProvider` is optional. A manifest without it keeps its earlier shape and
hash, so nothing changes for applications that do not offer files.

Files declares `fileProvider`. Update Core before Files, and update every
other reader of the capability catalog once. Mail also declares a read-only
provider for its attachments; see
[Mail capabilities](/en/docs/platform/mail-capabilities#offer-attachments-in-the-file-chooser).

Before your own application declares `fileProvider`, update every reader of
the capability catalog to a release that
[reads manifests from newer releases](/en/docs/platform/capabilities#read-manifests-from-other-cloud-releases):

- Core;
- every other application built on `@k2b/cloud`, because its global search
  reads the catalog for Commands, and so do `listCapabilityCatalog()` and
  `getCapabilityCatalogApp()`;
- the `capabilities` plugin of each `cld` profile, with
  `cld plugins update capabilities`.

A reader of cloud-v0.29.0 or earlier cannot read a manifest that carries
`fileProvider`. Core drops the application from its catalog, and the other
readers fail on the whole catalog page, so every application disappears for
them, not only the provider. See
[Deprecations and migrations](/en/docs/reference/deprecations-and-migrations#applications-can-offer-files-to-other-applications).

Readers that know `fileProvider` are tolerant in turn: a declaration with a
function they do not know is left out as a whole, and the application's other
capabilities stay available. Core logs the declaration with the entries it
left out.
