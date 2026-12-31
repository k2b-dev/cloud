# @k2b/luma

A photo editor for the browser. The package has two parts:

- `@k2b/luma` is the calculation: open a photo, describe the edits as plain data,
  draw a preview, go back and forth, and save a new file. It has no user
  interface and no texts for people.
- `@k2b/luma/editor` is the editor that a person uses, a Solid component. It
  holds a state, shows it, and calls the calculation.

Neither part knows accounts, addresses, or file paths, and neither sends anything.
The caller passes files as `File` or `Blob` and gets a `Blob` back. Only "Export" in
the editor gives a file to the person directly.

This package is private and is not published on npm.

## Use the editor

```tsx
import { Canvas } from "@k2b/ui/v2";
import { lazy } from "solid-js";
import "@k2b/luma/editor.css";

const PhotoEditor = lazy(async () => ({ default: (await import("@k2b/luma/editor")).PhotoEditor }));

<Canvas label="Photo editor" height="fill">
  <PhotoEditor
    photos={files().map((file) => ({ source: file, name: file.name }))}
    onSave={async ({ blob, name }, { signal }) => {
      const response = await fetch(addressOf(name), { method: "PUT", body: blob, signal });
      if (!response.ok) throw new Error("The photo could not be uploaded.");
    }}
    onClose={() => setFiles([])}
  />
</Canvas>;
```

- **Load it when a person opens it.** With `import()` as above, a page that does
  not open the editor loads none of its code.
- **Give it a place with a height.** The editor fills its place and follows the
  size of that place, not of the window. It needs a width of at least 320 pixels.
  Up to 640 pixels of width, the tools stand under the photo. In a low place, such
  as a phone held sideways, they stand beside it from 560 pixels on. The place
  needs the styles of `@k2b/ui/v2.css` and its class `k2-ui`. A Cloud application
  has both.
- **Allow its worker.** A page with a Content Security Policy of its own has to allow
  `worker-src blob:`. A worker reads the photo again for a sharp crop or zoom. Where the
  policy forbids it, the browser reports a violation and the page reads the photo itself,
  so it stands still for a moment, noticeably in Safari.
- **`photos` are the pictures to edit**, at least one. A photo is either there with
  its file, as above, or the editor loads it when a person opens it, see
  [A whole folder](#a-whole-folder). One list can hold both. The editor tells photos
  that are there apart by their `source`, so keep the same `File` or `Blob` for the
  same photo.
- **`first` says which photo is open first**: its `source`, or the `id` of one that
  the editor loads. Without it, or if `photos` does not have it, the first one is open.
- **`onSave` stores the photo.** With it, "Save" stands at the top, and it is off while
  nothing has changed. You get the whole photo with its edits as `blob`, its size in
  pixels, and its `name`. The settings in "Export" do not change any of it. Where no
  browser can write the format of the photo, such as HEIC, you get a JPEG, or a PNG if
  parts of it are transparent. `blob.type` then says so, and the name has the ending that
  fits: `IMG_1.heic` becomes `IMG_1.jpg`. Location, camera, and date are not in the file.
  `photo` says which photo it belongs to. Use it, and not the photo that was open last: a
  person may have gone on to another one by then. The editor waits for the promise and
  says so. If the promise rejects, the person reads the message of the error, keeps the
  edits, and can try again. Write that message for people and in their language. The
  `signal` ends when the editor or this photo goes away. Edits that a person makes in the
  meantime are not marked as saved.
- **Without `onSave`, a person can only export.** There is no button "Save". Ctrl+S
  exports, and an export counts as saved, because nothing else could.
- **`onClose` is called after the question.** The editor asks before a person
  loses something: unsaved edits, or a file that is still being made, exported, or
  stored by your `onSave`. All photos count, not only the open one. With `onSave`, the
  question also offers "Save", see [Save and export](#save-and-export). Without
  `onClose`, it shows no way to close.
- **Ask before you close the place yourself.** `ref` gives you a handle with
  `mayLeave()`. It asks the same question, and resolves to `false` if the person
  stays or a save fails. A page change inside the application and the browser's own way out are
  covered without it.
- **A converted photo keeps its type.** If `source` is a picture that you made
  from the chosen file, pass the media type of that file as `originalType` of the
  photo. Without it, a decoded HEIC photo would count as a PNG.
- **You can change `photos` at any time.** New ones appear in the strip. Before
  a photo goes away, the editor asks if something would be lost. If the person
  stays, it calls `onPhotosKept` with the photos that it still has. Set `photos`
  back to these.
- **`onAdd` shows a way to add photos** at the end of the strip. Let the person
  choose files there, and put them into `photos`. With `onAdd`, the strip is
  there for a single photo too.

The texts are in English and German, after the `LocaleProvider` of `@k2b/ui` or
the language of the page.

This version can crop, rotate, straighten, adjust, mark up, compare, and export.
Redactions are part of the calculation, but the editor does not offer them yet.

### A whole folder

For a photo that is not loaded yet, pass an `id` and a way to load it instead of the
`source`:

```tsx
<PhotoEditor
  photos={entries().map((entry) => ({
    id: entry.path,
    name: entry.name,
    load: async ({ signal }) => {
      const response = await fetch(`/files/${entry.path}`, { signal });
      if (!response.ok) throw new Error(`Status ${response.status}`);
      return response.blob();
    },
    thumbnail: `/thumbnails/${entry.path}?version=${entry.version}`,
    size: entry.size,
  }))}
  first={chosen().path}
  onSave={async ({ blob, name }, { photo, signal }) => {
    const body = new FormData();
    body.append("photo", blob, name);
    const response = await fetch(`/files/${photo.id}`, { method: "PUT", body, signal });
    if (!response.ok) throw new Error("The photo could not be stored.");
  }}
/>
```

- **`id` is what the editor tells the photo apart by**, such as its path. You can make
  the list anew at any time, for example with the next page of a folder. As long as a
  photo keeps its `id`, it keeps its edits.
- **`load` is called when a person opens the photo**, and at no other time. The `signal`
  ends when they go on to another photo first, or when the photo or the editor goes
  away. If it rejects, the editor says so in the place of the photo and offers another
  try. The person does not see the message of the error. If you had to convert the file,
  resolve to `{ source, originalType }` with the media type of the chosen one.
- **`thumbnail` is the address of a small picture.** The strip loads only those in sight
  and a few beside them. While the photo loads, its small picture stands in its place.
  It should show the whole photo. A square from the middle of the photo also stands at
  the right place. Without an address, or when it fails, the place stays quiet. The
  editor never loads a complete photo to make a small picture. It keeps no edits in it
  either: a dot marks a photo that is not saved, and an edited photo that is opened again
  has a quiet place until its picture is there. Give the small picture another address
  when the file changes.
- **The page fetches the small pictures**, because only then Safari ends the request
  for one that a person scrolled past. So the address has to be one that the page may
  read: on its own origin, or on one that allows it. A Content Security Policy has to
  allow `img-src blob:`. A small picture that comes back into view is fetched again, so
  let the browser cache it.
- **`size` is the width and the height of the photo** in pixels, as a person sees it:
  for a camera held sideways, after the turn. With it, nothing moves when the photo
  arrives. Without it, the editor takes the shape of the small picture and shows it as
  large as its place allows. Only a photo with fewer pixels than its place then becomes
  smaller when it arrives. Without a small picture either, the place is empty until
  then.

**What stays in the memory:** the file of the open photo, and the file of every photo
with edits, steps to undo or redo, settings of its own for "Export", or a save or an
export that runs or failed. Such a photo keeps this file until the editor closes or the
photo leaves `photos`, because its edits belong to exactly this file: after a save, the
address may deliver the saved picture, and the edits would be applied twice. Every other
photo is let go once the next one is open, and loaded again when a person comes back. A
`source` that you pass stays in the memory as long as you keep it.

### Mark up

The first tool is the hand: a drag moves the photo, and a click or a tap on a mark
selects it. The others draw with a pen or a marker, make an arrow or a shape, and
write text. The tool for shapes has a menu with rectangle, ellipse, triangle, star,
and heart. It shows and makes the shape that was chosen last. One list shows all
marks. The top row is drawn on top. The list selects, hides, sorts, and deletes marks.
A hidden mark is neither saved nor exported, and the editor says so at the top and beside
"Export".

With the pen, the marker, the arrow, and a shape, a drag on the picture draws. A click
selects the topmost mark there, and the frame around it moves and resizes it. A drag of
the hand on a mark without a frame moves the photo. With "Text", every
click writes: in the text that is there, or in a new one. A text stands exactly where a
person sees it while they write. At an edge it moves back when it grows, by more
words, by a larger size, or by another font. So it stays in the picture as long as it is
narrower than the picture. Moving the text, or straightening or cutting the photo, can
bring it over an edge. When the photo is then turned or mirrored, the text hangs over the
edge where that side of the picture went, with as much of it in the picture as before, and
the letters stay level. A long text can be too wide for the turned picture. Then less of
its height is cut off to make up for that, as far as there is room. What was cut off stays
cut off. After "Mirror", other letters of the text can be cut off than before, and the
same turns back lead to the same place. A text that is longer than a side of the picture is turned in the same way. Any other text
that is wholly in the picture keeps its top left corner on its place in the photo and moves
in from there when it has to. In an enlarged photo, the
view follows the words. Beside the picture, a drag still moves the photo.

Color, size, and font are those of the next mark and of the selected one. A text that is
open for writing counts as selected. A shape has two colors, one for its line and one
for its area, and the size is that of the line. Each color can be "None", but nobody
could see a shape without both. So when a person takes away the last one, its color goes
over to the other part. A shape with a fill is selected anywhere on its area, one
without a fill only at its line. A drag, a text, a color, or a series of arrow keys is
one step to undo. Selecting is no step.

**Six fonts come with the package**, so a text looks the same on every device. Their
files are loaded only when a person needs them: the one for a text with the tool for
text, and the others when the person opens the choice, where each name stands in its own
font. Your build writes the font files beside its code. Deliver them from there too, and
allow this address in `font-src` if the page has a content security policy.

**A chosen font is an edit of its photo at once**, also before its file is there. It can
be undone, "Close" asks about it, and it stays when the person opens another photo or
goes on writing in the text. Until the file is there, the text stands in the font from
before, and a save waits. A new text also waits for its font, and the person writes at
once: meanwhile it stands in "Plain", or in a font of the device while "Plain" itself is
missing. If the file cannot be loaded, the editor says so with that photo. The person can
try again, choose another font, or keep the old one if there is one. No file is saved
with another font than the chosen one unless the person decides so.

Everything works with the keyboard alone:

| Key | What it does |
| --- | --- |
| `3` | Opens "Mark up" |
| `H` `P` `M` `A` `S` `T` | Chooses the tool |
| Enter | Places a mark in the middle of what is seen of the picture and selects it, unless the hand is chosen. With "Text", it opens the field there. On selected text, it opens its words |
| Arrow keys | Move the selected mark. With Shift, they change its size |
| `[` and `]` | Make the line or the text smaller and larger |
| Alt with up or down | Moves the mark in the list |
| Delete | Deletes the mark |
| Escape | Takes back a drag or the text in the field, then clears the selection, then closes the editor |

In the list, up, down, Home, and End go from row to row.

### Save and export

"Save" hands the photo to your `onSave`. It stands at the top beside the tools, and on a
phone in the top bar, in every area. "Export" gives the person a new file and changes
nothing about the photo that you have.

The fourth area holds the format, the quality, the size, and the name of that file, and
the button "Export". It says which size the file will have, that hidden marks are missing
in it, and that details such as the location are removed.

The size is the original one, or the person limits the long edge, the width, the
height, or width and height. With both, the picture fits inside them. It keeps its
shape and never becomes larger than the crop.

The name is that of the photo until the person writes another one. The ending follows the
format and stands beside the field. An empty name becomes that of the photo again. Signs
that a file cannot have, such as `/` and `:`, become a hyphen, and a name longer than 240
bytes is cut.

**The editor brings the file to the person itself**, so there is nothing to pass for it.
Where the browser can ask for a place, as Chromium does on a page with HTTPS, the person
chooses one, and the editor says that the file was written or that no place was chosen.
Everywhere else it is a download. No browser tells a page what became of it, so the
editor says only that it was started, and another press makes it again.

**An export is no save** when you pass `onSave`: the edits stay unsaved, and "Close" asks
about them. A save and an export can run at the same time. Each button says that it is
busy, and only the full picture in the memory waits for the other one.

| Key | What it does |
| --- | --- |
| `4` | Opens "Export" |
| Ctrl+S or Cmd+S | Saves from every area. Without `onSave`, it exports |

With Ctrl+S, the person stays in the area where they are. A sign beside the name of the
photo says that it is not saved, being saved, or saved. If a save or an export fails, a
message stands over the photo, says which of the two it was, and offers another try. An
export for which the memory is not enough also offers a smaller size. A save never
becomes smaller, so its message names "Export" as the way to a smaller file. Only an
export with a number that is no size of the picture opens "Export", because the mistake
is in the field there.

**Before edits are lost, the editor asks "Save changes?"** It names the photo, or says how
many there are, and shows their small pictures. The answers are "Keep editing", "Discard",
and "Save":

- "Save" calls your `onSave` for each of these photos, one after another, and leaves
  when all of them are stored. A save or an export that runs already is not started
  again, but the editor waits for it. If a person took back an edit while it was being
  saved, the photo is saved once more, as it is shown.
- If one fails, the editor stays open and says which one. The photos before it are saved,
  and the others keep their edits.
- "Keep editing" and Escape go back at any time. A save that has begun goes on then, and
  the next photo is not started. While it saves, "Discard" is off.
- When you take a photo out of `photos`, the question is about this photo only.

If no edits are unsaved but a save or an export still runs, the editor asks "Stop saving?"
or "Stop exporting?". Stopping an export loses only that file, and the photo stays saved.

Without `onSave`, the question is "Discard your edits?" and has two answers. An export is
the save there, so the question about one that runs is "Stop saving?".

### Several photos

With more than one photo, the editor shows a strip with a small picture of each.
A ring marks the open photo, and a dot marks unsaved edits. Where the strip has
no room beside the bar with the zoom, such as on a phone, the name of the photo
opens a panel with all of them. Both have only the pictures in sight in the page, so a
folder may have thousands of photos.

- **Every photo keeps its edits** while another one is open, with its marks, all
  steps to undo, and the settings for its export. So going to another photo asks
  nothing. The question comes before something is lost.
- **A save or an export goes on** when the person opens another photo. If it fails
  there, the editor says so and offers the way back to that photo. The message ends
  when nothing of it is left, or when the person puts it away.
- **Only the open photo has its pixels in the memory.** The others are read
  again when a person comes back to them. Never more than one full picture is in
  the memory. So a photo that is opened while another one is being saved waits
  until that file is made.

In the strip, the left and right arrow keys, Home, and End move the focus, and
Enter opens the photo. In the panel, up and down go from row to row.

## Use the calculation

```ts
import { commit, currentStep, drawPreview, openPhoto, savePhoto, startHistory, undo } from "@k2b/luma";

const photo = await openPhoto(file);
let history = startHistory();

const { state } = currentStep(history);
history = commit(history, { ...state, look: "vintage", straighten: -2 });
drawPreview(photo, currentStep(history).state, canvas, { maxEdge: 1400 });

history = undo(history);
const { blob } = await savePhoto(photo, currentStep(history).state, { format: "image/jpeg" });
photo.close();
```

`close` gives the memory back. A closed photo can still be saved, and
`reopenPhoto` reads it again to show it. `drawThumbnail` draws a small square of
a file without opening it.

## One calculation

`render` in [`src/render.ts`](src/render.ts) turns a photo and a state into a
picture. The preview and the saved file both use it and differ only in size.
The order is fixed:

1. Place the photo: crop, rotation, straightening, mirroring.
2. Calculate its colors: sliders, look, vignette, grain.
3. Draw the marks.
4. Draw the redactions.
5. Fill the background, for JPEG only.

Grain, vignette, and line widths are measured in shares of the picture or of the
photo, so they look the same at every size. The grain comes from a fixed
sequence. The same state always gives the same picture in the same browser. Two
browsers differ slightly, because each one scales photos and draws lines and
text in its own way.

The tests compare the preview with the saved file over the whole picture, in
Chromium and in WebKit.

## The state

`EditState` in [`src/state.ts`](src/state.ts) is plain data that survives JSON.
`readState` reads it back, keeps only known fields, and fails with
`invalid-state` for anything else. Places of marks and redactions are shares of
the original photo, so they stay on their subject when the crop or the rotation
changes. A text hangs from its top left corner, and its letters are always level and
readable, however the photo is turned or mirrored, see [Mark up](#mark-up). A shape turns with the photo. Its
`top` says where its tip points to in the photo, and `shapeTop` gives the value for a
shape that is upright in the picture now.

Text needs its font before it can be measured or drawn. Wait for `loadFonts(state)`
before you call `drawPreview`, which draws at once and fails with `font-missing`
otherwise. `savePhoto` waits on its own. Neither ever takes another font instead.

`layerFrame` gives the box around a mark or a redaction as the person sees it, and
`resizeLayer` moves one corner of this box.

A redaction is an opaque black area. It is not a mark: it has no color and no
opacity, it cannot be hidden, and it is always drawn after all marks. It covers
slightly more than the area a person chose, at least two pixels, because the
edge of a slanted or scaled area would otherwise show a little of what is below.

The history holds states and never pictures. It reaches 50 edits back
(`undoLimit`).

## What saving keeps and removes

- **Place, camera, and date are gone.** A saved file is always encoded anew from
  the pixels. It has no EXIF, no GPS position, no XMP, no comment, and no small
  preview of the original. The tests read the bytes of saved JPEG, PNG, and WebP
  files for this.
- **Colors become sRGB.** A photo with wide colors, such as Display P3 from a
  phone, is converted when it is drawn. The strongest colors, which sRGB does not
  have, become the closest one that it has. Browsers add their general sRGB
  profile to some formats. The profile of the photo is not kept.
- **Transparency** stays in PNG and WebP. A JPEG gets a white background. Pass
  the `format` to `drawPreview` as well to show it.
- **A camera held sideways** needs no edit: the photo is upright in the preview,
  and the saved pixels are upright too.
- **The size** is that of the crop. The package makes a picture smaller only when
  the caller passes `maxEdge`, the long edge in pixels. For a width, a height, or
  both, `fitEdge(outputSize(photo, state), { width: 1200, height: 800 })` gives the
  `maxEdge` with which the picture fits inside them.
- Of an animation, only the first frame is saved.

`supportedFormats()` says what this browser can save. JPEG and PNG work
everywhere, WebP does not. Without a `format`, `savePhoto` takes the one that
`ownFormat(photo)` names: that of the photo, or, where the browser cannot save it,
PNG for a photo with transparent parts and JPEG for every other one. A crop does
not change it.

## Errors

Every failure is a `LumaError` with a `code`. The editor has a sentence for each of
them. Whoever uses the calculation alone translates the codes.

| Code | Meaning |
| --- | --- |
| `not-a-picture` | The content is no picture, whatever the name says. SVG counts as this. |
| `unsupported` | The browser does not know this format, for example HEIC in Chromium. The caller may convert the file first. |
| `damaged` | A part of the file is missing or broken. |
| `unreadable` | The browser can no longer read the file, for example because it was moved. |
| `too-large` | The memory or a limit of the browser is not enough. While saving, `maxEdge` is a smaller size to offer. |
| `cannot-encode` | This browser cannot save the requested format. |
| `invalid-state` | The state is not one that this package wrote. |
| `font-missing` | The font of a text is not loaded. Its file could not be loaded, or nobody waited for `loadFonts`. The next call tries again. |

A failed save leaves the photo, its preview, and the state as they were, and
gives back the memory it used. Nothing gets smaller on its own: the caller asks
the person and calls `savePhoto` again with the `maxEdge`. An `AbortSignal` ends
opening and saving early.

## Limits

- The preview has at most about three million pixels (2048 × 1536). Of a photo with
  48 megapixels, an eighth of the width is then 256 pixels wide. `sharpenPreview`
  reads the photo once more and keeps a second copy of only the part that the crop
  shows, again with at most three million pixels. Call it after a change of the
  crop, and draw again when it resolves to `true`. The preview is never enlarged.
- To show every pixel of a large photo, pass a `section` to `sharpenPreview` and
  `drawPreview`: the part of the picture that the person sees, in shares.
  `previewEdge` says from which size on you need it. The section has the pixels of
  the saved file. Its copy is a third one, with up to three million pixels, or as
  many as the screen shows if that is more.
- A full photo is in the memory only while it is opened, saved, or read for a
  sharper preview or a small picture. All this work waits in one line for the whole
  page, so there is never a second full photo in the memory, whichever came first.
  A save that starts during such a reading waits for it, and a photo that is opened
  during a save waits until the file is written.
- A file that was cut off and then closed with a correct end, or whose image data
  was overwritten in the middle, still looks complete from the outside. A JPEG
  like this opens with visible damage, as it does in any browser.
- A picture in which every pixel is transparent counts as `damaged`, because
  WebKit returns the same for a file that it could not read.
- The fonts have the letters of Western European languages. Other letters, such as
  Greek ones, come from the device, so they can look different on another one.
- WebP cannot be longer than 16,383 pixels on one side.

## Check it

```bash
bun run --cwd packages/luma typecheck
bun test packages/luma                # Chromium
```

The browser tests need Playwright's browsers. CI runs them in Chromium and in
WebKit. For WebKit on your machine, see
[Browser testing](../../apps/cloud/docs/docs/en/contributing/testing-browsers.md).

License: AGPL-3.0-or-later.
