# @k2b/luma

The calculation behind a photo editor: open a photo, describe the edits as plain
data, draw a preview, go back and forth, and save a new file. It runs in the
browser. It has no user interface, no texts for people, and no dependency on
Cloud. It sends nothing, stores nothing, and never learns a file name. The
caller passes a `File` or `Blob` and gets a `Blob` back.

This package is private and is not published on npm.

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
changes.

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
  the caller passes `maxEdge`.
- Of an animation, only the first frame is saved.

`supportedFormats()` says what this browser can save. JPEG and PNG work
everywhere, WebP does not.

## Errors

Every failure is a `LumaError` with a `code`. The caller translates it.

| Code | Meaning |
| --- | --- |
| `not-a-picture` | The content is no picture, whatever the name says. SVG counts as this. |
| `unsupported` | The browser cannot open this format, for example HEIC in Chromium. The caller may convert the file first. |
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

- The preview has at most about three million pixels (2048 × 1536). Only saving
  reads the full photo, and only for as long as it takes.
- The preview of a small crop therefore has few pixels. When a crop keeps an
  eighth of the width of a photo with 48 megapixels, its preview is about 270
  pixels wide. It is never enlarged; the saved file has all pixels.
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
