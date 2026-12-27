# PDF files

Import `pdf` from `@k2b/stdlib/pdf`. The consuming package needs the optional peer
`@cantoo/pdf-lib` 2.11.1. It runs in Bun, browsers and workers. Input bytes never change.

```text
pdf.inspect: (file: Uint8Array, options?: PdfOptions) => Promise<PdfResult<PdfInfo>>
pdf.reorderPages: (file: Uint8Array, order: readonly number[], options?: PdfOptions) => Promise<PdfResult<PdfFile>>
pdf.rotatePages: (file: Uint8Array, rotation: { degrees: 90 | 180 | 270; pages?: readonly number[] }, options?: PdfOptions) => Promise<PdfResult<PdfFile>>
pdf.placePicture: (file: Uint8Array, picture: Uint8Array, places: readonly PdfPicturePlace[], options?: PdfOptions) => Promise<PdfResult<PdfFile>>
```

```text
type PdfPicturePlace = { page: number; x: number; y: number; width: number; height?: number };
type PdfOptions = { maxBytes?: number; maxPages?: number; signal?: AbortSignal };
type PdfFile = { bytes: Uint8Array; notices: PdfNotice[] };
type PdfResult<T> = Result<T, PdfError>;
type PdfError = ServiceError<PdfErrorCode>;
```

Every page of the file stays in the result. Page numbers start at 1. A list names no page
twice. `reorderPages` names every page. `rotatePages` turns clockwise from the current
position, and without `pages` it turns all. There is no function to join files or to take
pages out.

```ts
import { pdf } from "@k2b/stdlib/pdf";

async function turn(file: Uint8Array, pages: number[], signal: AbortSignal) {
  const result = await pdf.rotatePages(file, { degrees: 90, pages }, { maxPages: 200, signal });
  if (!result.ok) return { error: result.error.code };
  return { bytes: result.data.bytes, lost: result.data.notices.map((notice) => notice.code) };
}
```

## Put a picture on a page

`placePicture` draws one PNG or JPEG on top of the page content, for example a drawn signature.
Call it a picture on the page and never a digital signature. `x` and `y` lead from the top left
corner of the page to the top left corner of the picture, in points and as a person sees the page
after crop and rotation. `inspect` gives `width` and `height` of the page in the same unit.
Without `height` the picture keeps its proportions. A place that is not completely on the page is
`INVALID_INPUT`, so move it back to the edge first. No dots are lost. The rotation that a camera
wrote (Exif) counts for JPEG and PNG, and all other Exif data stays out. A page whose content
programs could read in different ways ends with `PAGE_UNCLEAR`, and nothing changes. The message
names the page and the reason. Printing the file to a new PDF usually helps. A digital signature of the file is no longer valid afterwards:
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
`signature_invalidated`, `attachments_removed`, `xfa_removed`, `bookmarks_removed`,
`links_removed`, `destinations_removed`, `reading_order_unchanged`, `standard_unverified` (the file
says that it meets PDF/A or PDF/UA, and a picture was added) and `document_entry_removed`.

`document_entry_removed` with `Private` says that data which a program stored for itself held or
named a page or another part that is not in the result. All other private data stays as it is, in
any object. Only parts that every function writes anew, such as the list of pages and the trailer,
lose what a program added to them, with an entry such as `Pages.Example`.

When `reorderPages` moves a page, the pages for the print dialog (`PrintPageRange`), the parts of a
mailing (`DPartRoot`) and entries that the PDF standard does not know go, each with
`document_entry_removed`.

`links_removed` counts all actions that lost their target, not only jumps to a page. The
usual reason is a page that another program took out before, but left in the file. It is not
in the result.

## Errors and limits

Codes of `PdfErrorCode`: `DAMAGED`, `PASSWORD_REQUIRED`, `RESTRICTED`, `UNSUPPORTED`,
`PAGE_UNCLEAR`, `INVALID_PICTURE`, `TOO_LARGE`, `TOO_MANY_PAGES`, `INVALID_INPUT`, `ABORTED` and
`UNAVAILABLE` (missing peer). There is no partial result.

| Limit | Default |
|---|---|
| `maxBytes`, with the picture | 100 MiB |
| `maxPages` | 5000 |
| Unpacked structure of the file | 16 MiB and 32 times the size of the file, at most 128 MiB, fixed |
| Unpacked PNG | 128 MiB, fixed |
| Unpacked content of the pages that get a picture | 16 MiB and 32 times the size of the file, one page at most 128 MiB, fixed. Each step of a chain of filters counts |
| Values, names and table rows of the file | 1 million and 4 for each byte of the file, fixed. One object: 1 million |
| Bytes read, also when a part is read again | 1 MiB and 8 times the size of the file with its unpacked structure, fixed |
| Everything that the result, or the list of attached files of `inspect`, gets from the file | 32 MiB and twice the size of the file with its unpacked structure, fixed |
| Places in which a file shows one and the same page | 100, fixed, then `TOO_LARGE` |

One step blocks its thread for up to 0.05 s with 500 simple pages and up to 0.4 s with
26 MB or 120,000 links. Run larger files in a worker. `terminate()` also cancels a step that blocks.

Files from strangers can be built to do harm. The limits refuse most of them with `TOO_LARGE`,
but they promise no time and no memory, and an `AbortSignal` does not stop a step that blocks.
Read such files in a process or worker of their own, with a limit for time and for memory:

```ts
// Server, Bun on Linux: 1 GiB (in KiB) and 30 s. pdf-process.ts reads stdin, calls `pdf` and writes the bytes to stdout.
const child = Bun.spawn(["/bin/sh", "-c", 'ulimit -d 1048576 && exec "$@"', "sh", process.execPath, "pdf-process.ts"], {
  env: { PATH: process.env.PATH, MIMALLOC_ARENA_EAGER_COMMIT: "0" }, // no secrets
  stdin: file,
  stdout: "pipe",
  timeout: 30_000,
  killSignal: "SIGKILL",
});
const [bytes, code] = await Promise.all([child.stdout.bytes(), child.exited]); // Use the bytes only if code is 0.

// Page: end the worker when it takes too long. A page cannot limit its memory, so keep `maxBytes` low.
const timer = setTimeout(() => worker.terminate(), 30_000);
```

[Full documentation](https://github.com/k2b-dev/cloud/blob/main/packages/stdlib/docs/pdf.md)
has both examples in full and what each notice means.
