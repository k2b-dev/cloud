# Change PDF files

`@k2b/stdlib/pdf` checks a PDF file, appends files, changes the order of pages and
rotates them. Every page of the files stays in the result. Bytes go in and bytes come
out. It uses no network and no file system, and it runs in Bun, browsers and Web Workers.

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
| `pdf.reorderPages(file, order)` | Changes the order. `order` names every page once. |
| `pdf.rotatePages(file, { degrees, pages })` | Turns pages by 90, 180 or 270 degrees clockwise from how they lie now. Without `pages` it turns all. |

Page numbers start at 1. A list may not name a page twice.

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
An empty list means that nothing in the table below happened.

| `code` | Further values | Meaning |
|---|---|---|
| `signature_invalidated` | `field` | The file was signed. The field stays, but the signature no longer fits the file. |
| `form_field_renamed` | `field`, `renamedTo` | Another file has a field with this name, or one whose name starts the same up to the first dot. Both keep their values. `field` and `renamedTo` are the names up to that dot. Buttons that show, reset or send the field use the new name, and so do signatures that lock it. Scripts still use the old one. |
| `form_look_changed` | | The form fields of this file may look different, and a viewer may show less of them, such as no selected radio button. One file tells viewers to draw all fields anew (`NeedAppearances`), and another file with fields does not. A PDF can only say one of the two. The values stay. |
| `attachments_removed` | `files` | These files belonged to something that is not in the result, such as a tag of an appended file. |
| `bookmarks_removed` | `count` | The page of these bookmarks, or what their action names, is not in the result. |
| `links_removed` | `count` | These links and other actions named something that is not in the result, such as an article or a tag of an appended file. When you append, this is also for actions that could act on another file: a button that names a field which its own file does not have, one that imports data into the form (`ImportData`), one that finds a movie by its title, and every kind of action that the PDF standard does not know. An action that names several things keeps the rest. Actions that start after a lost one still run. |
| `destinations_removed` | `count` | These named places lost their page, or another file uses the same name. Links and bookmarks of the file still work. |
| `xfa_removed` | | The second description of the form (XFA) is gone. The normal fields stay. |
| `tags_removed` | | The tags for screen readers of an appended file are gone. |
| `reading_order_unchanged` | | Screen readers still follow the old order of the pages. |
| `metadata_removed` | | Title, author and other data about an appended file are gone. |
| `document_entry_removed` | `entry` | Another setting is gone, named as in the PDF standard. Examples are `Names.JavaScript`, `ViewerPreferences` and `Lang`. |
| `document_entry_shared` | `entry` | A setting or an action of this file now also counts for the pages of the other files. The [table below](#what-each-file-brings) says what that changes. |
| `standard_unverified` | `standard` | The first file claims to meet `PDF/A` or `PDF/UA`, for example `PDF/A-3B`. Nobody checked whether the result does. |
| `multiple_invoices` | `files` | The result holds more than one electronic invoice. Do not send it as one. |

### What each file brings

A PDF has many settings that count for the whole document. When you append, only one file
can bring them. This table says what happens to each part:

| Part | In the result | Notice |
|---|---|---|
| Pages, comments, links, form fields with their values, attached files, bookmarks, layers and page labels | From all files | |
| Links that name only the end of an address, when the file says how it starts (`URI`) | They get the full address, so they open the same page as before. | `document_entry_removed` if there is no full address |
| Buttons that reset or send all form fields | They only act on the fields of their own file. | `document_entry_shared` with `ResetForm` or `SubmitForm` if the button sends the whole document, names the fields that it leaves out, or finds no field of its own file |
| Signature fields that lock other fields when somebody signs | They lock the fields of their own file. | `document_entry_shared` with `SigFieldLock` if the field locks all but some fields, forbids changes to the whole document, or finds no field of its own file, and with `SV` if signing closes the whole document |
| Scripts of buttons, fields and pages | They stay and can act on the pages and fields of all files. | `document_entry_shared` with `JavaScript`, except for scripts that only format a number, a date or a text in their own field |
| Buttons that go to the first or the last page, print, or do something else to the whole document | They stay and act on the whole result. | `document_entry_shared` with `Named`, except for the next and the previous page |
| Title, author, tags, articles, the first look of the window, and data that only programs read | From the first file. They do nothing to the pages of the other files. | `metadata_removed`, `tags_removed` or `document_entry_removed` for the other files |
| Language (`Lang`) | From the first file. Programs may read the other pages aloud in the wrong language. | `document_entry_shared` |
| The mark that the document has tags (`MarkInfo`) | From the first file. Screen readers may skip the pages of the other files. | `document_entry_shared` |
| Colors for printing (`OutputIntents`) | From the first file. Colors on the other pages may look different. | `document_entry_shared` |
| Settings for printing and the direction of reading (`ViewerPreferences`) | From the first file, for example the number of copies or the pages to print | `document_entry_shared` |
| Scripts and actions that run when the document opens, closes, is saved or printed (`OpenAction`, `AA`, `Names.JavaScript`) | Those of the first file run for the whole document. Those of the other files are gone. | `document_entry_shared` |
| A list of files that viewers show in place of the pages (`Collection`) | From the first file. People first see this list and not the other pages. | `document_entry_shared` |
| A statement about what the document does not have (`Legal`) | From the first file. Nobody checked whether it is true for the other files. | `document_entry_shared` |
| Which uses, such as viewing or design, switch layers on and off (`OCProperties.D.Intent`) | From the first file with layers. Layers of the other files may show or hide something else. | `document_entry_shared` |
| Second description of the form (XFA), rights of a signed file (`Perms`), and settings that the PDF standard does not know | Gone, also from the first file | `xfa_removed` or `document_entry_removed` |

`document_entry_shared` names the file that the setting comes from. If another file has a
different setting of this kind, that one is gone and `document_entry_removed` says so. If all
files say the same, there is no notice.

- Form fields keep the alignment, the font and the text color that the form of their own file
  gives them. LibreOffice, WeasyPrint and LaTeX write forms that tell viewers to draw all
  fields anew. The result only says so if one of their fields has no stored look. If files
  differ in this, the notice `form_look_changed` names each file whose fields may look
  different. Text comments also keep the font that the form of their file gives them.
- A name of a field, a place or an attached file never finds something in another file. Only
  scripts can still do that.
- If two attached files have the same name, both stay. Links open the file of their own document.
- Comments go with their page.

### When pages move

Links, bookmarks, named places, page labels and the page at which the document opens follow
their page. A PDF can also say which pages the print dialog selects at first
(`PrintPageRange`). `reorderPages` removes this setting when a page moves, and reports
`document_entry_removed` with `ViewerPreferences.PrintPageRange`.

### What is not copied

A result has one catalog and one list of pages, both new. Some objects refer to the old ones.
A signature, for example, can name the whole old document. Such a reference then leads to the
new part, or it is empty. Every object that nothing in the result refers to is taken out.

Some programs take out a page but leave it in the file, where no viewer shows it. The
result does not have such a page. Links, bookmarks and named places that lead to it are
reported. Tags of the first file that describe it stay, and so does everything else that
the document still refers to. So a result may still tell something about a page that
another program took out.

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
| `TOO_LARGE` | 413 | The files or the unpacked data are over a limit, or the file repeats its lists far more often than a real document does |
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
| Unpacked structure of one file, without page content and pictures | 128 MiB | Fixed |
| Levels of form fields below each other | 1000 | Fixed. A deeper file is `DAMAGED`. |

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
- It does not change scripts. A script that names a field, a page or an attached file still
  uses the old name or number.

## How it is tested

The tests build difficult files in code: forms, attached files, signatures, rotated and
mixed pages, page boxes, bookmarks, layers, tags, shared lists, texts in different
encodings, passwords, objects that name the whole document, damaged files and 500 pages.
Every function runs on every file, and `pdfjs-dist` reads each result. Text, page size,
rotation, fields, attached files, bookmarks, links, labels and layers must match the
input, and every page must draw the same as before. In Chromium and WebKit the
functions must give the same bytes as in Bun.

One test makes long lists of eight kinds in two sizes. The time may only grow with the
size, and an `AbortSignal` must stop the work in between.

Small forms and text comments that differ in alignment, text style, fonts and `NeedAppearances`
are appended in every pair. Each must keep what the form of its own file gives it. Only the notice
`form_look_changed` allows a page to look different.

A table in the code says for each setting of a document what happens to it. A test appends a
file with this setting to a plain one, in both orders, and compares the setting and the
notices with the table. A setting without such a test fails. The kinds of action have such a
table and such tests as well. Further tests go through every key that a form field can have,
and through every place where a PDF names a page by its number.

Another test puts each kind of action that can name a page, or something on it, into every place
where an action can stand, and appends the file. An action that lost its target must be
reported.

`bun run test:pdf-collection` adds 43 public files and Poppler as a second reader. It
compares a picture of every page at 96 dpi:

- A page that did not turn must be the same in every pixel.
- A page that turned is drawn anew, and the edges of small letters differ. The mean
  color of each square of 4 mm may differ by up to 20 %. The page turned back must be the
  same in every pixel.
- A page with form fields may differ if the notice `form_look_changed` names its file.

The script needs `pdfinfo`, `pdftotext`, `pdftoppm` and `pdfdetach`. `--help` lists its
options. You can also pass your own files.
