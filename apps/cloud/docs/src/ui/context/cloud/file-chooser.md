# Cloud file chooser

`chooseFiles()` lets a user add files from this device or from any Cloud
application that offers files, and returns ordinary `File` objects. The
consuming application hands them to its existing upload path, so its limits,
progress, permissions, and checks stay as they are.

## Use the file chooser

Use it for the one "Attach" or "Add files" action of an upload. Call it from
the click or key handler of that action. Providers load only when a file action
starts; the window opens at once and shows what the browser knows from last
time. Discovery failures offer **Try again** in the same window. After an earlier action found
no providers, the next action opens the device's file dialog directly and
needs that user activation.

Do not add a second "From Cloud" button next to it, and do not use it to pick
a reference to a resource; use the
[resource picker](/en/ui/cloud/resource-picker) for that.

A `FileDropzone` or `ChatComposer` takes it as its `choose` function, so its
click or **Attach files** opens the chooser and drops keep their path. When a
dialog holds the dropzone, the chooser opens over it and returns to it, with
focus on the dropzone, when it closes.

## Import

```ts
import { chooseFiles } from "@k2b/cloud/browser/files";
```

## Choose or drop files in a v2 form

Pass `choose` to `FileDrop` so **Choose files** opens the Cloud chooser.
`FileDrop` accepts several files by default. Set `multiple: true` in
`chooseFiles` to allow the same selection there.

This example accepts PDFs up to 10 MiB each. Drops and pastes bypass the
chooser, so apply the same type and size limits to both controls.

```tsx
import { chooseFiles } from "@k2b/cloud/browser/files";
import { FileDrop, useToast } from "@k2b/ui/v2";

export function PdfAttachments(props: { onAttach: (files: File[]) => void }) {
  const toast = useToast();
  const accept = "application/pdf";
  const maxBytes = 10 * 1024 * 1024;
  return (
    <FileDrop
      hint="PDFs up to 10 MiB each"
      accept={accept}
      maxSize={maxBytes}
      choose={() => chooseFiles({ accept, maxBytes, multiple: true })}
      onFiles={props.onAttach}
      onReject={() => toast("Some files were skipped. Choose PDFs up to 10 MiB each.", { status: "bad" })}
    />
  );
}
```

Drop a PDF and a text file together. `onAttach` receives the PDF and the
toast explains the limit. Cancelling the chooser leaves the attachments
unchanged. Check any limit on the combined size in `onAttach` and validate
the files again on the server.

## Options

- `accept` uses `<input accept>` syntax. Provider files that do not match are
  shown disabled, with the reason. When only pictures are possible, other
  files are left out and counted: "3 other files are hidden. Only pictures
  are possible here."
- `multiple` allows several files. It defaults to `false`.
- `maxBytes` is the largest single file the consumer takes from a provider.
  The provider's read limit applies as well; larger files are shown disabled
  with the smaller limit.
- `maxFiles` and `maxTotalBytes` bound one choice, for example the
  attachments a draft can still take and Mail's attachment limit. Above
  them, **Add** stays disabled and the window says why. If the files are too
  large together, it also offers to leave out the largest one. If there are
  too many, the person removes some. Both count over all applications together. A file above
  `maxTotalBytes` is disabled like one above `maxBytes`. Without them, only
  the limit per file applies. Files picked or dropped from this device meet
  the same limits: the window says why and stays open; without
  providers a toast says why and it resolves `[]`.
- `context` names what the person works on as resource refs, for example
  the contacts a mail goes to, as `{ refs }` or as an async function that
  runs once when the window opens and a provider accepts it. Only such
  providers receive it, and they decide which files match. Refs are hints,
  never access.
- `noMatchingFiles` titles the empty root of a provider that received
  `context`, for example **No matching files for these recipients**. It
  defaults to **There is no matching file here.**
- `openDetail` shows the window as a page of a v2 `SettingsDialog` instead of
  a window above it. Pass `settings.openDetail`.
- `signal` closes the window and resolves `[]`. While the device's own
  dialog is open, an abort resolves `[]` at once and a later pick is dropped.

It resolves the chosen files in the order in which the person selected them, or `[]` when the user
cancels. Names from providers are cleaned of control characters, path
separators, and bidi controls. Images, PDF, audio, video, and Office files
get the type their first bytes prove, active content such as HTML or SVG
becomes `application/octet-stream` unless `accept` names it, and other types
keep the provider's; see
[File providers](/en/docs/platform/file-providers#add-files-from-providers).

## Presentation

One window for every application, up to 1160 × 740 px from 64 rem and a
full-height sheet below. Its size stays the same in every step.

- **Sidebar:** **From this device** and **Recent** at the top. Below them, one
  group per application in the order of the person's app bar, with the name
  the application gives itself. A group shows the folders of the application's
  root as places, as many as fit without scrolling and at least three, and the
  rest behind **Show all 31**. An opened group stays open, also next time.
  Files that lie directly in the root are behind one more place in front of the
  folders, **All files**. A provider that received `context` always has this
  place, so its matching files are one click away.
- **Recent** mixes the newest files of all applications that offer them. Above
  them stand up to three folders the person took a file from last. The window
  opens here. Without a provider that offers recent files, it opens in the
  first place.
- **Tiles or list:** a tile shows the picture of the file or a sheet with the
  kind of file, the name, and the short line the application gives. The list
  shows columns for the name, the time, and the size. The browser remembers
  the choice.
- **Selecting:** one click selects a file, a second click takes it back. A
  double click adds the selection at once, if both clicks hit the same file.
  With `multiple: false`, one click takes the file. Shift and a click select a
  range. The selection stays while the person changes the folder or the
  application. It stands in a row at the bottom, where each file can be
  removed.
- **Search:** one field for all applications, with the hits in groups by
  application, five each and the rest behind **Show all**. It finds places
  too. If an application can search only one folder, the window says so.
- **Large view:** the space key or the button on a tile opens the
  [`Lightbox`](/en/ui/content/media#lightbox) with its normal renderers. A
  button in it selects the file. Escape leads back to the same file.
- **On a phone,** the buttons **Photos**, **Camera**, and **From device** stand
  above the tabs **Recent** and **Places**. In a low window, such as a phone on
  its side or with its keyboard open, they stand beside the tabs.
- **Files from this device** can also be dropped or pasted anywhere in the
  window. Alone they are the whole answer. When files of an application are
  selected, they join the selection.

A press counts only for something that stood under the pointer, at this place,
for 0.3 seconds before the press began. It makes no difference what was there
before: nothing, a placeholder, another file, or the page below the window. The
same holds after the whole window moved, for example with the size of the browser.
This holds for every part of the window except the buttons for this device,
which count at once because they only open a dialog of the device. Keys and
screen readers that press without a pointer count at once too. Late answers move nothing: newer files wait
behind **Show 3 newer files**. An application that fails or needs more than 10 seconds is marked
**Not responding** in its group, with **Try again**, while the others work.

After **Add**, each file shows its progress. At most three are read at once.
**Cancel** stops them and keeps the selection. Meanwhile the window takes
nothing new: the buttons for this device, dropping, and pasting are off, and a
file that still comes is named in a message. If a file fails, the window
names it and offers **Try again** and **Add the others**.

The code of the window loads with the first call. Until then the window stands
in its final size, says **Loading the files…**, and can be cancelled.

## Accessibility

The search field has the focus from the start, except on phones. The arrow
keys move the mark through the files while the focus stays in the field. Enter
selects a file or opens a folder, and adds the selection when the marked file
is already selected. Without a marked file, Enter adds the selection, but not
while a folder, a search, or the first files are loading. Control and Enter
adds the selection from anywhere, like the button **Add**. Space
opens the large view. Alt and the left arrow key, or Backspace in an empty
field, lead one folder up. Typing anywhere searches. In the sidebar, the arrow
keys move from place to place. If a button that has the focus goes, such as
**Try again**, the focus moves to the search field, or to the files on a phone.

Files that cannot be chosen stay in the list, marked `aria-disabled`, and
their reason is read out. Each folder change is announced with its name and
number of entries. Escape clears the search first, then closes the window and
returns the focus to the action that opened it; Back on a phone closes it too.

## Save files

`saveFiles()` is the other direction: it saves copies of files a page already
shows into any Cloud application that stores files, such as Files. Offer it
beside each download, not instead of it.

```ts
import { SAVE_FILES_ICON, SaveFilesButton, saveFiles, saveFilesLabel } from "@k2b/cloud/browser/files";
```

- `SaveFilesButton` is an `IconButton` with the `ti-folder-down` icon. Pass
  `files`, an accessor of `{ name, content, mediaType?, size? }`, where
  `content` is a `Blob` or a same-origin URL such as the download route.
  With `all`, its label saves every file of a list.
- In menus and in a `Lightbox` item's `actions`, use
  `saveFilesLabel(locale)` and `SAVE_FILES_ICON` and call `saveFiles()`.
- The label names the application once the page knows that exactly one
  stores files, for example **Save report.pdf to Files**, and says
  **Save report.pdf to…** before that. Only the accessible name and tooltip
  change, so an icon button never moves. Do not use it as a text button.

In the dialog, the applications that store files sit
on the left, and it opens in the first; with none, it says calmly that no
application can store files and suggests the download. Files appear in the
folder list but are disabled, so people see taken names. The footer status
says **Choose a folder**, **You cannot save in this folder**, or **Saves to
Docs**, and **Save** is enabled only in a writable folder.

After **Save**, each file shows its progress. A taken name turns that file's
row into a name field prefilled as `Report (2).pdf` with its own **Save**;
Enter saves it too. Failed files name the reason, and the footer **Save**
tries them again. **Cancel**, Escape, and Back on a phone stop what is still
running; files already saved stay saved. When the dialog closes after
saving, a confirmation toast links to the saved file, for example **Show in
Files**.

Focus starts on the open application. After **Save**, it moves to **Cancel**,
then to the first name field or the footer **Save** when a file needs the
person. The title names the file or the number of files.

## Runtime

The window and the save dialog share the provider list, read from the
capability catalog and once more behind the kept list each time one of them
opens, and call each provider's `list`, `read`, and `save`
capabilities as the signed-in user.
Every provider authorizes each call. See
[File providers](/en/docs/platform/file-providers) for the contract.

## Example

```ts
const files = await chooseFiles({ multiple: true, maxFiles: 20, maxTotalBytes: 100 * 1024 * 1024 });
if (files.length > 0) await uploadAttachments(files);
```
