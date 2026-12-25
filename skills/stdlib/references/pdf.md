# PDF files

Import `pdf` from `@k2b/stdlib/pdf`. The consuming package needs the optional peer
`@cantoo/pdf-lib` 2.11.1. It runs in Bun, browsers and workers. Input bytes never change.

```text
pdf.inspect: (file: Uint8Array, options?: PdfOptions) => Promise<PdfResult<PdfInfo>>
pdf.append: (files: readonly Uint8Array[], options?: PdfOptions) => Promise<PdfResult<PdfFile>>
pdf.extractPages: (file: Uint8Array, pages: readonly number[], options?: PdfOptions) => Promise<PdfResult<PdfFile>>
pdf.reorderPages: (file: Uint8Array, order: readonly number[], options?: PdfOptions) => Promise<PdfResult<PdfFile>>
pdf.rotatePages: (file: Uint8Array, rotation: { degrees: 90 | 180 | 270; pages?: readonly number[] }, options?: PdfOptions) => Promise<PdfResult<PdfFile>>
pdf.split: (file: Uint8Array, parts: readonly (readonly number[])[], options?: PdfOptions) => Promise<PdfResult<PdfFile[]>>
```

```text
type PdfOptions = { maxBytes?: number; maxPages?: number; signal?: AbortSignal };
type PdfFile = { bytes: Uint8Array; notices: PdfNotice[] };
type PdfResult<T> = Result<T, PdfError>;
type PdfError = ServiceError<PdfErrorCode> & { document?: number };
```

Page numbers start at 1. A list names no page twice. `reorderPages` names every page.
To remove pages, pass the others to `extractPages`. `rotatePages` turns clockwise from
the current position. `document` in errors and notices counts the files from 0.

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
`signature_invalidated`, `form_field_renamed`, `form_fields_removed`,
`attachments_removed`, `layers_removed`, `unused_content_kept`, `bookmarks_removed`, `links_removed`, `destinations_removed`,
`xfa_removed`, `tags_removed`, `reading_order_unchanged`, `metadata_removed`,
`document_entry_removed`, `standard_unverified` and `multiple_invoices`.

The first file of `append` keeps its title, settings, scripts and tags. Fields, attached
files, bookmarks, links, layers and page labels come from all files.

`extractPages` and `split` keep only what the remaining pages use. Title, metadata, scripts
stay, and so do attached files that no page shows. A file that a page or a comment shows goes with its
last page, even if the document lists it too. `links_removed` counts all actions that lost their target,
not only jumps to a page. Entries that the PDF standard does not know are
dropped from the pages and the document, with `document_entry_removed`. With `unused_content_kept` a damaged page kept
everything that its file offers, so the result may hold content of the other pages. Tell the
person before they pass the file on.

## Errors and limits

Codes of `PdfErrorCode`: `DAMAGED`, `PASSWORD_REQUIRED`, `RESTRICTED`, `UNSUPPORTED`,
`TOO_LARGE`, `TOO_MANY_PAGES`, `INVALID_INPUT`, `ABORTED` and `UNAVAILABLE` (missing
peer). There is no partial result.

| Limit | Default |
|---|---|
| `maxBytes` for all files of a call | 100 MiB |
| `maxPages` for all files of a call | 5000 |
| All parts of a `split` | 4 × `maxBytes` |
| Unpacked structure of one file | 128 MiB, fixed |

One step blocks its thread for up to 0.05 s with 500 simple pages and up to 0.6 s with
53 MB or 240,000 objects. Run larger files in a worker. `terminate()` also cancels a step that blocks.
A harmful file can block for seconds and use several GB, so lower `maxBytes` for files
from strangers.
[Full documentation](https://github.com/k2b-dev/cloud/blob/main/packages/stdlib/docs/pdf.md)
has the worker example and what each notice means.
