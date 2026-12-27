# PDF files

Import `pdf` from `@k2b/stdlib/pdf`. The consuming package needs the optional peer
`@cantoo/pdf-lib` 2.11.1. It runs in Bun, browsers and workers. Input bytes never change.

```text
pdf.inspect: (file: Uint8Array, options?: PdfOptions) => Promise<PdfResult<PdfInfo>>
pdf.append: (files: readonly Uint8Array[], options?: PdfOptions) => Promise<PdfAppendResult>
pdf.reorderPages: (file: Uint8Array, order: readonly number[], options?: PdfOptions) => Promise<PdfResult<PdfFile>>
pdf.rotatePages: (file: Uint8Array, rotation: { degrees: 90 | 180 | 270; pages?: readonly number[] }, options?: PdfOptions) => Promise<PdfResult<PdfFile>>
```

```text
type PdfOptions = { maxBytes?: number; maxPages?: number; signal?: AbortSignal };
type PdfFile = { bytes: Uint8Array; notices: PdfNotice[] };
type PdfResult<T> = Result<T, PdfError>;
type PdfError = ServiceError<PdfErrorCode>;

type PdfAppendResult = Result<PdfAppendedFile, PdfAppendError>;
type PdfAppendedFile = { bytes: Uint8Array; notices: PdfAppendNotice[] };
type PdfAppendError = ServiceError<PdfAppendErrorCode> & { document?: number };
```

A PDF with form fields can only be the first file of `append`. `FORM_NOT_FIRST`: one file
has fields, so put that file, `document`, first. `SEVERAL_FORMS`: more than one has
fields, and only one can. Every page of the files stays in the result. Page numbers start
at 1. A list names no page twice. `reorderPages` names every page. `rotatePages` turns
clockwise from the current position. Only errors and notices of `append` have `document`.
It counts the files from 0.

```ts
import { pdf } from "@k2b/stdlib/pdf";

async function join(files: Uint8Array[], signal: AbortSignal) {
  const result = await pdf.append(files, { maxPages: 200, signal });
  if (!result.ok) return { error: result.error.code, file: result.error.document };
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
`links_removed`, `destinations_removed`, `reading_order_unchanged` and `document_entry_removed`.
`PdfAppendNotice` has these and `comment_look_changed`, `tags_removed`, `metadata_removed`,
`document_entry_shared`, `standard_unverified` and `multiple_invoices`.

With `comment_look_changed` text comments of that file may get another font, so ask the
person to look at the result.

Every function compares the files with the result before it returns. Something that is gone or
different and that no notice names ends the call with `UNSUPPORTED`.

The first file of `append` keeps its title, settings, scripts, tags and form. Attached
files, bookmarks, links, layers and page labels come from all files. Settings of a form
without fields and the name of the list of layers come from the first file only, with an
entry such as `AcroForm.DR` or `OCProperties.D.Name` for the others. Entries of the
document and of pages that the PDF standard does not know are gone from all files, also
from the first one, with `document_entry_removed`. `document_entry_shared` names a setting
or action of `document`, such as `Lang`, `MarkInfo`, `OutputIntents`, `SubmitForm` or
`JavaScript`, that now also counts for the other files. `document_entry_removed` with
`Private` says that data which a program stored for itself held or named a page or another
part that is not in the result. All other private data stays as it is, in any object. Only
parts that every function writes anew, such as the list of pages and the trailer, lose
what a program added to them, with an entry such as `Pages.Example`.
`document_entry_removed` with `URI` says that relative links of that file, for example to
`terms.pdf`, lost the start of their address.

When `reorderPages` moves a page, the pages for the print dialog (`PrintPageRange`), the parts of a
mailing (`DPartRoot`) and entries that the PDF standard does not know go, each with
`document_entry_removed`.

`links_removed` counts all actions that lost their target, not only jumps to a page. The
usual reason is an article or a tag of an appended file, or a named place that the file
itself does not have. An action of an appended file that resets, sends, fills or hides
fields goes as well, because only the first file has fields. A page that another program
took out before, but left in the file, is not in the result. `append` also removes a
target that names its page by a number that the file does not have.

## Errors and limits

Codes of `PdfErrorCode`: `DAMAGED`, `PASSWORD_REQUIRED`, `RESTRICTED`, `UNSUPPORTED`,
`TOO_LARGE`, `TOO_MANY_PAGES`, `INVALID_INPUT`, `ABORTED` and `UNAVAILABLE` (missing peer).
`PdfAppendErrorCode` has these, `FORM_NOT_FIRST` and `SEVERAL_FORMS`. There is no partial result.

| Limit | Default |
|---|---|
| `maxBytes` for all files of a call | 100 MiB |
| `maxPages` for all files of a call | 5000 |
| Unpacked structure of one file with its metadata | 16 MiB and 32 times the size of the file, at most 128 MiB, fixed |
| Values, names and table rows of one file | 1 million and 4 for each byte of the file, fixed. One object: 1 million |
| Bytes read, also when a part is read again | 1 MiB and 8 times the size of the file with its unpacked structure, fixed |
| Everything that the result, or the list of attached files of `inspect`, gets from one file | 32 MiB and twice the size of the file with its unpacked structure, fixed |
| Places in which a file shows one and the same page | 100, fixed, then `TOO_LARGE` |

One step blocks its thread for up to 0.05 s with 500 simple pages and up to 0.6 s with
53 MB or 240,000 objects. Run larger files in a worker. `terminate()` also cancels a step that blocks.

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
