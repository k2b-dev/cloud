# Change PDF files

`@k2b/stdlib/pdf` checks a PDF file and puts its pages together in a new way. It
appends files, takes out pages, changes their order, rotates them and splits a file.
Bytes go in and bytes come out. It uses no network and no file system, and it runs in
Bun, browsers and Web Workers.

```sh
bun add @k2b/stdlib @cantoo/pdf-lib@2.11.1
```

`@cantoo/pdf-lib` is an optional peer. The first call loads it. No other entry point of
stdlib loads it. Reading invoices with [`einvoice.parsePdf`](./einvoice.md) still uses
`pdf-lib`.

`@cantoo/pdf-lib` is under the MIT license, with parts from pdf.js under Apache-2.0, and it
installs `tslib` under 0BSD.

```ts
import { pdf } from "@k2b/stdlib/pdf";

const result = await pdf.append([letter, terms]); // Uint8Array each
if (!result.ok) {
  console.error(result.error.code, result.error.document); // "PASSWORD_REQUIRED", 1
} else {
  await save(result.data.bytes);
  for (const notice of result.data.notices) console.log(notice.code, notice.document);
}
```

| Function | What it does |
|---|---|
| `pdf.inspect(file)` | Tells protection, pages with size and rotation, form fields, signatures and attached files |
| `pdf.append(files)` | Puts the files one after the other. The first file is the base. |
| `pdf.extractPages(file, pages)` | Makes a file with only these pages, in this order |
| `pdf.reorderPages(file, order)` | Changes the order. `order` names every page once. |
| `pdf.rotatePages(file, { degrees, pages })` | Turns pages by 90, 180 or 270 degrees clockwise from how they lie now. Without `pages` it turns all. |
| `pdf.split(file, parts)` | Makes one file for each list of pages |

Page numbers start at 1. To remove pages, pass the others to `extractPages`. A list may
not name a page twice.

No function changes the bytes that you pass in. The same call gives the same bytes.

## Check a file first

```ts
const info = await pdf.inspect(file);
if (info.ok && info.data.protection !== "password") {
  info.data.pages[0]; // { number: 1, width: 842, height: 595, rotation: 90 }
  info.data.fields; // [{ name: "address.city", kind: "text" }]
  info.data.signatures; // ["Signature1"]
  info.data.attachments; // [{ name: "factur-x.xml" }, { name: "note.txt", page: 2 }]
}
```

`width` and `height` are the visible size in points (1/72 inch), as a person sees the
page. The crop, the rotation and the unit of the page are already part of them.

| `protection` | Meaning | `inspect` | Other functions |
|---|---|---|---|
| `none` | Not protected | Tells everything | Work |
| `restricted` | Opens without a password, but is protected with an owner password | Tells everything | `RESTRICTED` |
| `password` | Opens only with a password | Tells only this | `PASSWORD_REQUIRED` |

A `restricted` file may still allow some or all changes. The functions do not look at that
and refuse every such file, because the result would no longer be protected.

`signatures` lists the signed fields. `inspect` does not check whether a signature is
valid. `inspect` also does not read bookmarks, layers, page numbers and what the pages
draw, so a damaged file can pass here and end with `DAMAGED` in another function.

`attachments` also lists files that belong to a comment, a picture or a tag. A file that
several pages use appears once for each `page`. It has a `page` also if the document lists
it again, as PDF/A-3 files do. A file without `page` belongs to the document, or the PDF does
not tell the page. Pages can share one list of pictures. A file on such a picture then appears
for each of these pages, even if only one of them draws it.

## Find out what was not kept

`notices` is data for your program. Your application writes the texts for people. Each
notice has a `code` and `document`, the position of the file in the call, counted from 0.
An empty list means that nothing in the table below was lost.

| `code` | Further values | Meaning |
|---|---|---|
| `signature_invalidated` | `field` | The file was signed. The field stays, but the signature no longer fits the file. |
| `form_field_renamed` | `field`, `renamedTo` | Another file has a field with this name, or one whose name starts the same up to the first dot. Both keep their values. `field` and `renamedTo` are the names up to that dot. Buttons that show, reset or send the field use the new name. Scripts still use the old one. |
| `form_fields_removed` | `fields` | These fields were only on pages that are not in the result. |
| `attachments_removed` | `files` | These files belonged to something that is not in the result: a page, a comment, a picture or a tag. They are gone even if the document lists them too. |
| `layers_removed` | `layers` | Only pages that are not in the result use these layers. |
| `unused_content_kept` | | The content of a page is damaged or over a limit, so nobody can tell which pictures and fonts it needs. The page keeps all that its file offers. The result may hold content of pages that you left out. |
| `bookmarks_removed` | `count` | The page of these bookmarks, or what their action names, is not in the result. |
| `links_removed` | `count` | These links and other actions named something that is not in the result, such as a page, a comment, a video or a field. An action that names several things keeps the rest. Actions that start after a lost one still run. |
| `destinations_removed` | `count` | These named places lost their page, or another file uses the same name. Links and bookmarks of the file still work. |
| `xfa_removed` | | The second description of the form (XFA) is gone. The normal fields stay. |
| `tags_removed` | | The tags for screen readers of an appended file are gone. |
| `reading_order_unchanged` | | Screen readers still follow the old order of the pages. |
| `metadata_removed` | | Title, author and other data about an appended file are gone. |
| `document_entry_removed` | `entry` | Another setting is gone, named as in the PDF standard. Examples are `Names.JavaScript`, `ViewerPreferences` and `Lang`. When you leave out pages, this can be `PieceInfo`, the private data of a drawing program, `DPartRoot`, the letters of a mailing, or an entry that the standard does not know. Such an entry of a page is named like `Page.OrigPage`. |
| `standard_unverified` | `standard` | The first file claims to meet `PDF/A` or `PDF/UA`, for example `PDF/A-3B`. Nobody checked whether the result does. |
| `multiple_invoices` | `files` | The result holds more than one electronic invoice. Do not send it as one. |

### What each file brings

When you append, the first file keeps its title, settings, scripts and tags. Pages, form
fields with their values, attached files, bookmarks, links, layers and page labels come
from all files.

- Files that belong to the document stay in every result, also in every part of a split.
- A file that something on a page shows belongs to that page, even if the document lists it
  too. It stays as long as one of its pages does.
- If two attached files have the same name, both stay. Links open the file of their own document.
- A field with several places keeps the places on the remaining pages.
- Comments go with their page.
- A form field that also has a place on a remaining page keeps its value.

### What stays when you leave out pages

Many programs write one list of pictures and fonts for all pages. The functions read what
each remaining page draws and keep only the entries that it names. Pictures, text, fonts,
comments, fields, layers, tags and attached files of the other pages are not in the result,
also not hidden. There is one exception: the notice `unused_content_kept`.

What describes the whole document stays, even if it was made from a page that is gone:

- The title, the author and other metadata. A program may have put a small picture of the
  first page there.
- The settings of the document.
- Attached files that no page shows, and tags that name no page.
- Scripts, also one that names a field or a comment of a page that is gone. The functions do
  not read scripts.
- An entry of a shared list that a remaining page names but does not draw.
- An entry that the standard does not know, on something that stays, such as a picture or a
  comment.

A result has one catalog and one list of pages, both new. Some objects refer to the old ones.
A signature, for example, can name the whole old document. Such a reference then leads to the
new part, or it is empty. Every object that nothing in the result refers to is taken out.

Read these parts with another tool if a file must not tell anything about the pages that
you left out.

## Handle errors

Every function returns a [`Result`](./core.md#result). An error has a stable `code`, a
`status` for HTTP and, if one file is the reason, `document`. There is never a partial
result.

| `code` | `status` | Reason |
|---|---|---|
| `DAMAGED` | 422 | The file is no PDF, is cut off or contradicts itself |
| `PASSWORD_REQUIRED` | 422 | The file opens only with a password |
| `RESTRICTED` | 422 | The file is protected with an owner password |
| `UNSUPPORTED` | 422 | A program builds the pages when the file opens (dynamic XFA), or the file is packed or protected in an unknown way, for example with a certificate instead of a password |
| `TOO_LARGE` | 413 | The files, the parts of a split or the unpacked data are over a limit, or the file repeats its lists far more often than a real document does |
| `TOO_MANY_PAGES` | 413 | The files have more pages than `maxPages` |
| `INVALID_INPUT` | 400 | The call names no file, a page that does not exist or an impossible rotation |
| `ABORTED` | 408 | The signal stopped the work |
| `UNAVAILABLE` | 503 | `@cantoo/pdf-lib` is not installed |

These functions are stricter than a PDF viewer. A viewer guesses when the table of
contents of a damaged file is wrong, and it may show too few pages. These functions
refuse the file with `DAMAGED`. Opening it in a viewer and printing it to a new PDF often
helps.

They refuse a file when, for example:

- A table names an older part or a size that cannot be right.
- An object stands in the file, but no table lists it.
- A number, a word or a reference does not end where it should.
- The number of pages, a page box or the order of the bookmarks is wrong.
- The content of a page is missing.

Not all damage can be found. If a changed character gives another valid file, such as `80`
instead of `30` in a color, the functions copy what the file says now. They also do not
report a wrong file ID or a wrong position of an object that the result does not need.

## Limits

| Limit | Value | Change it with |
|---|---|---|
| Size of all files of a call | 100 MiB | `maxBytes` |
| Pages of all files of a call | 5000 | `maxPages` |
| Size of all parts of a `split` | 4 × `maxBytes` | `maxBytes` |
| Unpacked structure of one file, without page content and pictures | 128 MiB | Fixed |
| Unpacked page content of one file, read only when you leave out pages | 512 MiB, and 128 MiB for one part | Fixed. Pages over the limit give the notice `unused_content_kept`. |
| Names of lost fields, files and layers in all parts of a `split` | 100 million | Fixed. More are `TOO_LARGE`. |
| Levels of form fields or of layer groups below each other | 1000 | Fixed. A deeper file is `DAMAGED`. |

```ts
await pdf.append(files, { maxBytes: 20 * 1024 * 1024, maxPages: 200, signal: controller.signal });
```

The input and the result are in memory at the same time.

The functions pause between steps, so other work can run. An `AbortSignal` takes effect
at the next pause. One step blocks its thread for this long:

| Input | Longest step |
|---|---|
| 500 pages of text, 0.2 MB | 0.05 s |
| 585 pages with many drawings, 8 MB | 0.2 s |
| 585 pages with many drawings, 26 MB | 0.4 s |
| Two such files, 53 MB together | 0.5 s |
| 300 pages with 120,000 links, 2 MB | 0.3 s |
| Two such files, 4 MB together | 0.6 s |

These are the highest values from Bun, Chromium and WebKit on one server. A phone is
slower. The whole call takes longer than one step: 4 to 10 seconds for the 120,000 links,
because the time grows with the number of objects in a file.

`split` reads the document once and then only what each part needs. On the same server, these
files were split into single pages:

| Input | 125 pages | 250 pages | 500 pages |
|---|---|---|---|
| Text only | 0.3 s | 0.5 s | 0.9 s |
| 60 tags on every page | 0.7 s | 0.8 s | 1.6 s |
| 60 form fields on every page | 0.7 s | 1.1 s | 2.2 s |

A file made to cause harm costs more. In a test, a file of 45 MB with five million tiny
objects blocked for up to 8 seconds and used several GB of memory. For files from strangers, set
a lower `maxBytes` and use a worker or a process of its own.

### Use a worker for long files

In a page, run long files in a worker, so that typing and scrolling stay smooth. On a
server, a worker keeps other requests going.

```ts
// pdf-worker.ts
import { pdf } from "@k2b/stdlib/pdf";

self.onmessage = async ({ data: files }: MessageEvent<Uint8Array[]>) => {
  const result = await pdf.append(files);
  self.postMessage(result);
};
```

```ts
const worker = new Worker(new URL("./pdf-worker.ts", import.meta.url), { type: "module" });
worker.onmessage = ({ data: result }) => {
  worker.terminate();
  show(result);
};
worker.onerror = () => showError();
worker.postMessage(files);
```

To cancel, call `worker.terminate()`. It also stops a step that blocks. Results and
errors are plain data, so they pass between threads unchanged.

## What it does not do

- It adds and checks no signatures.
- It does not remove passwords or repair damaged files.
- It does not check whether a result meets PDF/A or is a valid electronic invoice.
- It does not change the order of the tags when pages move.

## How it is tested

The tests build difficult files in code: forms, attached files, signatures, rotated and
mixed pages, page boxes, bookmarks, layers, tags, shared lists, texts in different
encodings, passwords, objects that name the whole document, damaged files and 500 pages.
Every function runs on every file, and `pdfjs-dist` reads each result. Text, page size,
rotation, fields, attached files, bookmarks, links, labels and layers must match the
input, and every remaining page must draw the same as before. In Chromium and WebKit the
functions must give the same bytes as in Bun.

One file carries a mark in everything that belongs to a page. The test takes out each page
and searches the unpacked result for the marks of the others. A second copy of this file
refers to the old document from many places that a result can keep. Another test makes long lists
of nine kinds in two sizes. The time may only grow with the size, and an `AbortSignal` must
stop the work in between. Seven kinds of long documents, for example with tags or fields on every page, are
split into single pages in two sizes. There, too, the time may only grow with the size.

One test puts each kind of action that can name a page, or something on it, into every place
where an action can stand. When its target is left out, the result must report it.

`bun run test:pdf-collection` adds 43 public files and Poppler as a second reader. It
compares a picture of every page at 96 dpi:

- A page that did not turn must be the same in every pixel.
- A page that turned is drawn anew, and the edges of small letters differ. The mean
  color of each square of 4 mm may differ by up to 20 %. The page turned back must be the
  same in every pixel.

The script needs `pdfinfo`, `pdftotext`, `pdftoppm` and `pdfdetach`. `--help` lists its
options. You can also pass your own files.
