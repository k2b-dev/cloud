# @k2b/luma

A photo editor for the browser. The package has two parts:

- `@k2b/luma` is the calculation: open a photo, describe the edits as plain data,
  draw a preview, go back and forth, and save a new file. It has no user
  interface and no texts for people.
- `@k2b/luma/editor` is the editor that a person uses, a Solid component. It
  holds a state, shows it, and calls the calculation.

Neither part knows accounts, addresses, or file paths. They send nothing and
store nothing. The caller passes a `File` or `Blob` and gets a `Blob` back.

This package is private and is not published on npm.

## Use the editor

```tsx
import { Canvas } from "@k2b/ui/v2";
import { lazy } from "solid-js";
import "@k2b/luma/editor.css";

const PhotoEditor = lazy(async () => ({ default: (await import("@k2b/luma/editor")).PhotoEditor }));

<Canvas label="Photo editor" height="fill">
  <PhotoEditor
    source={file}
    name={file.name}
    onSave={async ({ blob }, { signal }) => {
      const response = await fetch("/api/photos", { method: "POST", body: blob, signal });
      if (!response.ok) throw new Error("The photo could not be uploaded.");
    }}
    onClose={() => setFile(undefined)}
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
- **`onSave` stores the file.** The editor waits for the promise and says so. If
  the promise rejects, the person reads the message of the error, keeps the edits,
  and can try again. Write that message for people and in their language.
  The `signal` ends when the editor goes away. Edits that a person makes in the
  meantime are not marked as saved.
- **`onClose` is called after the question.** The editor asks before a person
  loses something: unsaved edits, or a file that is still being made or that your
  `onSave` still stores. Without `onClose`, it shows no way to close.
- **Ask before you close the place yourself.** `ref` gives you a handle with
  `mayLeave()`. It asks the same question, and resolves to `false` if the person
  stays. A page change inside the application and the browser's own
  way out are covered without it.
- **Another `source` replaces the photo.** Here too, the editor asks first if
  something would be lost. If the person stays, it calls `onSourceKept` with the photo that
  is still open. Set `source` back to that photo.

The texts are in English and German, after the `LocaleProvider` of `@k2b/ui` or the
language of the page.

This version edits one picture: crop, rotate, straighten, adjust, mark up,
compare, and export. Redactions are part of the calculation, but the editor does not
offer them yet. Several pictures at once are planned.

### Mark up

A person draws with a pen, a marker, an arrow, a rectangle, or an ellipse, and
writes text. One list shows all marks. The top row is drawn on top. The list
selects, hides, sorts, and deletes marks. A hidden mark is not saved, and the
editor says so at the top and beside "Save".

A drag on the picture draws. A click selects the topmost mark there, and the frame
around it moves and resizes it. With "Text", every click writes: in the text that is
there, or in a new one. A text stands exactly where a person sees it while they write.
At an edge it moves back as it grows, so that it stays in the picture as long as it is
narrower than the picture. In an enlarged photo, the view follows the words. Beside the
picture, a drag still moves the photo.
Color and size are those of the next mark and of the selected one. A drag, a text,
or a series of arrow keys is one step to undo. Selecting is no step.

Everything works with the keyboard alone:

| Key | What it does |
| --- | --- |
| `3` | Opens "Mark up" |
| `P` `M` `A` `R` `E` `T` | Chooses the tool |
| Enter | Places a mark in the middle of what is seen of the picture and selects it. With "Text", it opens the field there. On selected text, it opens its words |
| Arrow keys | Move the selected mark. With Shift, they change its size |
| `[` and `]` | Make the line or the text smaller and larger |
| Alt with up or down | Moves the mark in the list |
| Delete | Deletes the mark |
| Escape | Takes back a drag or the text in the field, then clears the selection, then closes the editor |

In the list, up, down, Home, and End go from row to row.

### Export

The fourth area holds the format, the quality, the size, and "Save". It says which
size the file will have, that hidden marks are missing in it, and that details such
as the location are removed.

The size is the original one, or the person limits the long edge, the width, the
height, or width and height. With both, the picture fits inside them. It keeps its
shape and never becomes larger than the crop.

| Key | What it does |
| --- | --- |
| `4` | Opens "Export" |
| Ctrl+S or Cmd+S | Saves from every area |

With Ctrl+S, the person stays in the area where they are. "Saving…" and "Saved"
stand beside the name of the photo. If the save fails, a message stands over the
photo and offers another try or a smaller size. Only a number that is no size of the
picture opens "Export", because the mistake is in the field there.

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
changes. The corner of a text stays there too, but its letters are always level and
readable, however the photo is turned or mirrored.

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
- The full photo is in the memory only while it is opened, saved, or read for a
  sharper preview. After opening, all this work on one photo waits in a line, so
  the full photo is never there twice, whichever came first. A save that starts
  during such a reading waits for it.
- A file that was cut off and then closed with a correct end, or whose image data
  was overwritten in the middle, still looks complete from the outside. A JPEG
  like this opens with visible damage, as it does in any browser.
- A picture in which every pixel is transparent counts as `damaged`, because
  WebKit returns the same for a file that it could not read.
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
