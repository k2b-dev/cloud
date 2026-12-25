# PDF files

Import `pdf` from `@k2b/stdlib/pdf`. The consuming package needs the optional peer
`@cantoo/pdf-lib` 2.11.1. It runs in Bun, browsers and workers. Input bytes never change.

```text
pdf.inspect: (file: Uint8Array, options?: PdfOptions) => Promise<PdfResult<PdfInfo>>
pdf.append: (files: readonly Uint8Array[], options?: PdfOptions) => Promise<PdfResult<PdfFile>>
pdf.reorderPages: (file: Uint8Array, order: readonly number[], options?: PdfOptions) => Promise<PdfResult<PdfFile>>
pdf.rotatePages: (file: Uint8Array, rotation: { degrees: 90 | 180 | 270; pages?: readonly number[] }, options?: PdfOptions) => Promise<PdfResult<PdfFile>>
pdf.placePicture: (file: Uint8Array, picture: Uint8Array, places: readonly PdfPicturePlace[], options?: PdfOptions) => Promise<PdfResult<PdfFile>>
```

```text
type PdfPicturePlace = { page: number; x: number; y: number; width: number; height?: number };
type PdfOptions = { maxBytes?: number; maxPages?: number; signal?: AbortSignal };
type PdfFile = { bytes: Uint8Array; notices: PdfNotice[] };
type PdfResult<T> = Result<T, PdfError>;
type PdfError = ServiceError<PdfErrorCode> & { document?: number };
```

Every page of the files stays in the result. Page numbers start at 1. A list names no
page twice. `reorderPages` names every page. `rotatePages` turns clockwise from the
current position. `document` in errors and notices counts the files from 0.

```ts
import { pdf } from "@k2b/stdlib/pdf";

async function join(files: Uint8Array[], signal: AbortSignal) {
  const result = await pdf.append(files, { maxPages: 200, signal });
  if (!result.ok) return { error: result.error.code, file: result.error.document };
  return { bytes: result.data.bytes, lost: result.data.notices.map((notice) => notice.code) };
}
```

## Put a picture on a page

`placePicture` draws one PNG or JPEG on top of the page content, for example a drawn signature.
Call it a picture on the page and never a digital signature. `x` and `y` lead from the top left
corner of the page to the top left corner of the picture, in points and as a person sees the page
after crop and rotation. `inspect` gives `width` and `height` of the page in the same unit.
Without `height` the picture keeps its proportions. A place that is not completely on the page is
`INVALID_INPUT`, so move it back to the edge first. No dots are lost, and Exif data of a
photo stays out. A digital signature of the file is no longer valid afterwards:
`signature_invalidated` says so. A file without that notice had none.

```ts
import { pdf } from "@k2b/stdlib/pdf";

/** `click` is where the person clicked, from 0 to 1 across and down the shown page. */
async function placeAt(file: Uint8Array, drawing: Uint8Array, number: number, click: { across: number; down: number }) {
  const info = await pdf.inspect(file);
  if (!info.ok || info.data.protection === "password") return info;
  const page = info.data.pages[number - 1];
  if (!page) return info;
  const [width, height] = [Math.min(180, page.width), Math.min(60, page.height)];
  const x = Math.min(click.across * page.width, page.width - width);
  const y = Math.min(click.down * page.height, page.height - height);
  return pdf.placePicture(file, drawing, [{ page: number, x, y, width, height }]);
}
```

## Check first

`PdfInfo` has `protection`: `none`, `restricted` or `password`. With `password` it has
nothing else. Otherwise it lists `pages` (visible size in points and `rotation`),
`fields`, `signatures`, `attachments` and `dynamicForm`. The other functions refuse
`restricted`, `password` and `dynamicForm`. `inspect` does not check signatures and does
not read bookmarks, layers and what the pages draw, so a damaged file can pass here and end with
`DAMAGED` in another function.

## Show what was lost

Always handle `notices`. Write the texts in the application. Codes of `PdfNotice`:
`signature_invalidated`, `form_field_renamed`, `form_look_changed`, `attachments_removed`,
`xfa_removed`, `bookmarks_removed`, `links_removed`, `destinations_removed`, `tags_removed`,
`reading_order_unchanged`, `metadata_removed`, `document_entry_removed`,
`document_entry_shared`, `standard_unverified` and `multiple_invoices`.

With `form_look_changed` a viewer may show less of the fields of that file, so ask the person
to look at the result. The values are kept.

The first file of `append` keeps its title, settings, scripts and tags. Fields, attached
files, bookmarks, links, layers and page labels come from all files.
`document_entry_shared` names a setting or action of `document`, such as `Lang`, `MarkInfo`,
`OutputIntents`, `ResetForm`, `SigFieldLock` or `JavaScript`, that now also counts for the pages
and fields of the other files.

`links_removed` counts all actions that lost their target, not only jumps to a page. The
usual reason is an article or a tag of an appended file. A button that names a field which its
own file does not have goes as well, so that it does not act on another file. A page that
another program took out before, but left in the file, is not in the result.

## Errors and limits

Codes of `PdfErrorCode`: `DAMAGED`, `PASSWORD_REQUIRED`, `RESTRICTED`, `UNSUPPORTED`,
`INVALID_PICTURE`, `TOO_LARGE`, `TOO_MANY_PAGES`, `INVALID_INPUT`, `ABORTED` and `UNAVAILABLE` (missing
peer). There is no partial result.

| Limit | Default |
|---|---|
| `maxBytes` for all files of a call, with the picture | 100 MiB |
| `maxPages` for all files of a call | 5000 |
| Unpacked structure of one file | 128 MiB, fixed |

One step blocks its thread for up to 0.05 s with 500 simple pages and up to 0.6 s with
53 MB or 240,000 objects. Run larger files in a worker. `terminate()` also cancels a step that blocks.
A harmful file can block for seconds and use several GB, so lower `maxBytes` for files
from strangers.
[Full documentation](https://github.com/k2b-dev/cloud/blob/main/packages/stdlib/docs/pdf.md)
has the worker example and what each notice means.
