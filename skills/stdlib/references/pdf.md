# PDF files

Import `pdf` from `@k2b/stdlib/pdf`. The consuming package needs the optional peer
`@cantoo/pdf-lib` 2.11.1. It runs in Bun, browsers and workers. Input bytes never change.

```text
pdf.inspect: (file: Uint8Array, options?: PdfOptions) => Promise<PdfResult<PdfInfo>>
pdf.extractPages: (file: Uint8Array, pages: readonly number[], options?: PdfOptions) => Promise<PdfResult<PdfPart>>
pdf.split: (file: Uint8Array, parts: readonly (readonly number[])[], options?: PdfOptions) => Promise<PdfResult<PdfPart[]>>
pdf.reorderPages: (file: Uint8Array, order: readonly number[], options?: PdfOptions) => Promise<PdfResult<PdfFile>>
pdf.rotatePages: (file: Uint8Array, rotation: { degrees: 90 | 180 | 270; pages?: readonly number[] }, options?: PdfOptions) => Promise<PdfResult<PdfFile>>
```

```text
type PdfOptions = { maxBytes?: number; maxPages?: number; signal?: AbortSignal };
type PdfFile = { bytes: Uint8Array; notices: PdfNotice[] };
type PdfPart = { bytes: Uint8Array; notices: PdfLeftOutNotice[] }; // PdfNotice and three more codes
type PdfResult<T> = Result<T, PdfError>;
type PdfError = ServiceError<PdfErrorCode>;
```

Page numbers start at 1. A list names no page twice. To remove pages, name the others in
`extractPages`. `split` makes one file for each list, and a page can stand in several.
`reorderPages` names every page. `rotatePages` turns clockwise from the current position,
and without `pages` it turns all. There is no function to join files.

```ts
import { pdf } from "@k2b/stdlib/pdf";

async function turn(file: Uint8Array, pages: number[], signal: AbortSignal) {
  const result = await pdf.rotatePages(file, { degrees: 90, pages }, { maxPages: 200, signal });
  if (!result.ok) return { error: result.error.code };
  return { bytes: result.data.bytes, lost: result.data.notices.map((notice) => notice.code) };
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
`links_removed`, `destinations_removed`, `reading_order_unchanged` and
`document_entry_removed`. `extractPages` and `split` return `PdfLeftOutNotice`, which adds
`form_fields_removed`, `layers_removed` and `tag_texts_kept`. The last one says that a tag covers a remaining
page and also something that is gone, and that a text for both, such as a description, stays as a whole.
`form_fields_removed`, `layers_removed` and `attachments_removed` have a `count`. Show this number. In
`PdfLeftOutNotice`, the lists `fields`, `layers` and `files` beside it end after the first 1,000 names.

`document_entry_removed` with `StructTreeRoot` says that all tags for screen readers are gone, because
something in them has a form that the functions cannot place on a page, or also belongs to another part of
the document. The rest of the file stays.

`extractPages` and `split` leave out what only the other pages show: pictures, fonts, comments,
fields, tags, bookmarks and attached files. An entry that leads to something the functions do not
know goes as well, with `document_entry_removed` such as `Annot.IRT`. If a file writes something in
a form that the standard does not allow and nobody can tell to which page it belongs, these two
functions refuse it with `UNSUPPORTED`, for example for a comment without a `Subtype`. Metadata, scripts and
files of the document stay, also if they tell something about a page that is gone.

`document_entry_removed` with `Page.Resources` says that a level above the page had more pictures
or fonts than the page itself. pdf.js would show them, the standard does not.

`document_entry_removed` with `Private` says that data which a program stored for itself held or
named a page or another part that is not in the result. If all pages stay, all other private data
stays as it is, in any object. Only parts that every function writes anew, such as the list of
pages and the trailer, lose what a program added to them, with an entry such as `Pages.Example`.

When a page moves, the pages for the print dialog (`PrintPageRange`), the parts of a
mailing (`DPartRoot`) and entries that the PDF standard does not know go, each with
`document_entry_removed`.

`links_removed` counts all actions that lost their target, not only jumps to a page. The usual
reason is a page that you left out, or one that another program took out before but left in the
file.

## Errors and limits

Codes of `PdfErrorCode`: `DAMAGED`, `PASSWORD_REQUIRED`, `RESTRICTED`, `UNSUPPORTED`,
`TOO_LARGE`, `TOO_MANY_PAGES`, `INVALID_INPUT`, `ABORTED` and `UNAVAILABLE` (missing
peer). There is no partial result.

| Limit | Default |
|---|---|
| `maxBytes` | 100 MiB |
| `maxPages` | 5000 |
| Unpacked structure of the file | 16 MiB and 32 times the size of the file, at most 128 MiB, fixed |
| Values, names and table rows of the file | 1 million and 4 for each byte of the file, fixed. One object: 1 million |
| Bytes read, also when a part is read again | 1 MiB and 8 times the size of the file with its unpacked structure, fixed |
| Everything that the result, or the list of attached files of `inspect`, gets from the file | 32 MiB and twice the size of the file with its unpacked structure, fixed |
| Unpacked page content that `extractPages` and `split` read | 64 MiB and 64 times the size of the file, at most 512 MiB, fixed |
| Values that one call looks at, also the same one again | 3 million, 8 for each byte of the file with its unpacked structure and 20,000 for each result, fixed |
| All parts of a `split` together | 4 times `maxBytes`, and 20 million names of lost fields, files and layers |
| Fonts with thousands of widths, one list for each letter | A `split` into very many files can be `TOO_LARGE`. Split in several calls |
| Places in which a file shows one and the same page | 100, fixed, then `TOO_LARGE` |

One step blocks its thread for up to 0.05 s with 500 simple pages and up to 0.4 s with
26 MB or 120,000 links. A `split` of 500 pages into 500 files takes 2 to 23 s in all, with
steps of up to 0.7 s. Run larger files in a worker. `terminate()` also cancels a step that blocks.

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
