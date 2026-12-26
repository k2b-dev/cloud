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
| `pdf.append(files)` | Puts the files one after the other. The first file is the base. Only one of them can have form fields, and it must be the first one. |
| `pdf.reorderPages(file, order)` | Changes the order. `order` names every page once. |
| `pdf.rotatePages(file, { degrees, pages })` | Turns pages by 90, 180 or 270 degrees clockwise from how they lie now. Without `pages` it turns all. |
| `pdf.placePicture(file, picture, places)` | [Puts a PNG or JPEG on pages](#put-a-picture-on-a-page), for example a drawn signature. |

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

## Put a picture on a page

`placePicture` draws one PNG or JPEG on top of what a page shows. The result is a picture on
the page, also if it shows a drawn signature. It is no digital signature and proves nothing.

```ts
const result = await pdf.placePicture(contract, drawing, [
  { page: 3, x: 320, y: 700, width: 180, height: 60 },
  { page: 4, x: 72, y: 72, width: 90 },
]);
```

Each place says where the picture goes as a person sees the page, after its rotation and
within its crop:

- `x` and `y` lead from the top left corner of the page to the top left corner of the
  picture. `x` counts to the right and `y` counts down.
- The unit is the point (1/72 inch), as in the `width` and `height` of `pdf.inspect`. A
  picture in the bottom right corner has `x = page.width - width` and
  `y = page.height - height`.
- The picture fills `width` and `height`. Without `height` it keeps its proportions.
- It always stands upright for the person, also on a rotated page.

A picture must be completely on the page. If a part of it would lie outside, the call ends
with `INVALID_INPUT`, because nobody would see that part. Several places can be on one page.
The file keeps the picture once, however many places it has.

A few files have a crop box that is wider or higher than the page itself. Poppler then shows
more of the page than other readers do, so there the picture is farther from the edge.

In a browser, a click on a page that is shown `shown.width` pixels wide becomes a place with
`x = click.x * page.width / shown.width`, and the same for `y`.

### Which pictures work

| Picture | What happens |
|---|---|
| PNG | All kinds work, also with transparency and interlaced ones. The page shows through where the picture is transparent. |
| JPEG | Works with gray, RGB and CMYK colors. If the camera was turned, the picture stands upright (Exif), as in a browser. |
| Other formats, 12-bit, lossless or arithmetic JPEG | `INVALID_PICTURE` |
| A file that is cut off or damaged | `INVALID_PICTURE`. A JPEG has no checksum, so a changed byte in the middle of its data is not always found. |

The picture keeps all of its dots, so it stays as sharp as the original when somebody prints
it. For a drawn signature, about 4 dots for each point give 300 dpi. A color profile stays
with the picture. Other data that a camera or a program wrote into it, such as the place of a
photo, does not get into the PDF.

### What changes in the file

Everything else on the page stays as it was. Comments and form fields lie above the picture.
The text of the page stays, also below the picture, so do not use a picture to hide something.

- **Digital signatures.** If somebody signed the file with a certificate, the signature is no
  longer valid. The result has the notice `signature_invalidated` for each signed field. No
  such notice means that the file had no signature. Ask the person before you change a file
  for which `pdf.inspect` lists `signatures`.
- **Screen readers.** The picture has no description. If the file claims to meet `PDF/A` or
  `PDF/UA`, the notice `standard_unverified` says that nobody checked it again.

## Find out what was not kept

`notices` is data for your program. Your application writes the texts for people. Each
notice has a `code` and `document`, the position of the file in the call, counted from 0.
An empty list means that nothing in the table below happened.

| `code` | Further values | Meaning |
|---|---|---|
| `signature_invalidated` | `field` | The file was signed. The field stays, but the signature no longer fits the file. |
| `comment_look_changed` | | Text comments of this file may look different. They have no stored look, so viewers draw them with a font of the form, and only the first file keeps its form. |
| `attachments_removed` | `files` | These files belonged to something that is not in the result, such as a tag of an appended file. |
| `bookmarks_removed` | `count` | The page of these bookmarks, or what their action names, is not in the result. |
| `links_removed` | `count` | These links and other actions named something that is not in the result, such as an article or a tag of an appended file. When you append, this is also for actions that could act on another file: one that resets, sends, fills or hides form fields and stands in an appended file, one that finds a movie by its title, and every kind of action that the PDF standard does not know. An action that names several things keeps the rest. Actions that start after a lost one still run. |
| `destinations_removed` | `count` | These named places lost their page, or another file uses the same name. Links and bookmarks of the file still work. |
| `xfa_removed` | | The second description of the form (XFA) is gone. The normal fields stay. |
| `tags_removed` | | The tags for screen readers of an appended file are gone. |
| `reading_order_unchanged` | | Screen readers still follow the old order of the pages. |
| `metadata_removed` | | Title, author and other data about an appended file are gone. |
| `document_entry_removed` | `entry` | Another setting is gone, named as in the PDF standard. Examples are `Names.JavaScript`, `ViewerPreferences` and `Lang`. An entry of a page that the standard does not know is named like `Page.Example`. |
| `document_entry_shared` | `entry` | A setting or an action of this file now also counts for the pages of the other files. The [table below](#what-each-file-brings) says what that changes. |
| `standard_unverified` | `standard` | The first file claims to meet `PDF/A` or `PDF/UA`, for example `PDF/A-3B`. Nobody checked whether the result with the appended pages or the picture does. |
| `multiple_invoices` | `files` | The result holds more than one electronic invoice. Do not send it as one. |

### What each file brings

A PDF has many settings that count for the whole document. When you append, only one file
can bring them. This table says what happens to each part:

| Part | In the result | Notice |
|---|---|---|
| Pages, comments, links, attached files, bookmarks, layers and page labels | From all files | |
| Form fields | From the first file, unchanged. If another file has a field, `append` refuses with `FORM_NOT_FIRST` or `SEVERAL_FORMS`. | |
| Links that name only the end of an address, when the file says how it starts (`URI`) | They get the full address, so they open the same page as before. | `document_entry_removed` if there is no full address |
| Buttons that send the whole document and not only the form fields | They send the whole result. | `document_entry_shared` with `SubmitForm` |
| Signature fields that nobody has signed yet | They stay. Whoever signs one signs the whole result, and a lock in the field also counts for all of it. | |
| Scripts of buttons, fields and pages | They stay and can act on the pages of all files and on the form fields. | `document_entry_shared` with `JavaScript` |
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
| Second description of the form (XFA), rights of a signed file (`Perms`), and settings and entries of pages that the PDF standard does not know | Gone, also from the first file | `xfa_removed` or `document_entry_removed` |

`document_entry_shared` names the file that the setting comes from. If another file has a
setting of this kind as well, that one is gone and `document_entry_removed` says so.
There is no notice when both files say the same in a setting that names nothing in its
file, such as the language. A setting that names pages, fields or scripts means something
else in each file, so the notices come also when the text is the same.

- A form without a field is no reason to refuse a file. It is left out.
- With `FORM_NOT_FIRST` another order works. With `SEVERAL_FORMS` none does. Then print all
  but one of these files to a new PDF, so that their fields become part of the pages.
  `pdf.inspect` lists the fields of a file.
- A name of a place or an attached file never finds something in another file. Only
  scripts can still do that.
- If two attached files have the same name, both stay. Links open the file of their own document.
- Comments go with their page.

### When pages move

Links, bookmarks, named places, page labels and the page at which the document opens follow
their page. A PDF can also say which pages the print dialog selects at first
(`PrintPageRange`). `reorderPages` removes this setting when a page moves, and reports
`document_entry_removed` with `ViewerPreferences.PrintPageRange`.

A PDF for a mass mailing (PDF/VT) says for each recipient at which page the letter starts and
ends. When a page moves, a page of another recipient could stand in between. So `reorderPages`
then removes these parts, also if they would still fit, and reports `document_entry_removed` with
`DPartRoot`.

A setting or an entry of a page that the PDF standard does not know could name pages by their
old number. When a page moves, it is removed and reported as `document_entry_removed`.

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
| `INVALID_PICTURE` | 422 | The picture is no PNG or JPEG, is cut off or damaged, or is a kind of JPEG that no PDF can show. `document` is missing, because the PDF is not the reason. |
| `TOO_LARGE` | 413 | The files or the unpacked data are over a limit, or the file repeats a list, a dictionary or a text far more often than a real document does |
| `TOO_MANY_PAGES` | 413 | The files have more pages than `maxPages` |
| `FORM_NOT_FIRST` | 422 | One file has form fields and is not the first one. Put this file, `document`, first. |
| `SEVERAL_FORMS` | 422 | More than one file has form fields, and only one can. `document` is the second of them. |
| `INVALID_INPUT` | 400 | The call names no file, a page that does not exist, an impossible rotation, or a place that is not completely on the page |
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
- The content of a page ends in the middle of a text or a list. Only `placePicture` checks
  this, and only on the pages that get the picture.

Not all damage can be found. If a changed character gives another valid file, such as `80`
instead of `30` in a color, the functions copy what the file says now. They also do not
report a wrong file ID or a wrong position of an object that the result does not need.

## Limits

| Limit | Value | Change it with |
|---|---|---|
| Size of all files of a call, with the picture | 100 MiB | `maxBytes` |
| Pages of all files of a call | 5000 | `maxPages` |
| Unpacked structure of one file, without page content and pictures | 128 MiB | Fixed |
| Unpacked PNG, for example 33 million dots with transparency | 128 MiB | Fixed |
| Unpacked content of a page that gets a picture | 128 MiB | Fixed |
| Texts and values that the result gets from one file | 32 MiB and twice the size of the file with its unpacked structure | Fixed. It stops a small file whose links all get the same long address. |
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
| A PNG with transparency, 1200 x 400 dots | 0.1 s |
| A PNG with transparency, 4000 x 1500 dots | 0.3 s |
| A photo as a PNG with transparency, 4000 x 3000 dots, 22 MB | 3.8 s |
| The same photo without transparency | 0.1 s |

These are the highest values from Bun, Chromium and WebKit on one server. A phone is
slower. The whole call takes longer than one step: 4 to 10 seconds for the 120,000 links,
because the time grows with the number of objects in a file.

A PDF keeps transparency apart from the colors, so such a PNG is packed again in one step. If
people can choose any photo, call `placePicture` in a worker or make the photo smaller first.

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

- It adds no digital signatures and does not check them. `placePicture` only draws a picture.
- It does not remove passwords or repair damaged files.
- It does not check whether a result meets PDF/A or is a valid electronic invoice.
- It does not change the order of the tags when pages move.
- It does not change scripts. A script that names a page or an attached file still uses the
  old number or name.

## How it is tested

The tests build difficult files in code: forms, attached files, signatures, rotated and
mixed pages, page boxes, bookmarks, layers, tags, shared lists, texts in different
encodings, passwords, objects that name the whole document, damaged files and 500 pages.
Every function runs on every file, and `pdfjs-dist` reads each result. Text, page size,
rotation, fields, attached files, bookmarks, links, labels and layers must match the
input, and every page must draw the same as before. In Chromium and WebKit the
functions must give the same bytes as in Bun.

One test makes long lists of eight kinds in two sizes. Another one puts long rows of zeros,
digits, spaces and open brackets into different places of a file. The time may only grow
with the size, and an `AbortSignal` must stop the work in between. Small files that use one
long text in thousands of places must end with `TOO_LARGE`. For long lists and dictionaries that
many links, files, pages or fields share, a test counts how many parts the functions look at. A list in the test names
every regular expression that repeats something, so a new one needs a test of its time.

Files with text comments that have no stored look are appended to files with and without a
form. Only the notice `comment_look_changed` allows a page to look different.

A table in the code says for each setting of a document what happens to it. A test appends a
file with this setting to a plain one, in both orders, and compares the setting and the
notices with the table. A setting without such a test fails. The table also says whether a value
names something of its own file, and the test appends every such file to itself. The kinds
of action have such a table and such tests as well. Further tests go through every key that
a form field can have, and through every place where a PDF names a page by its number.

Another test puts each kind of action that can name a page, or something on it, into every place
where an action can stand, and appends the file. An action that lost its target must be
reported.

A picture whose four quarters have different colors goes onto pages with all rotations and
different boxes, and onto every page of every file. The test compares every dot of the page
before and after. The quarters must lie where the call put them, and nothing around them may
change. Transparent quarters must show the page. The test makes PNG and JPEG files of every
kind in the table above, and damages them.

`bun run test:pdf-collection` adds 43 public files and Poppler as a second reader. It
compares a picture of every page at 96 dpi:

- A page that did not turn must be the same in every pixel.
- A page that turned is drawn anew, and the edges of small letters differ. The mean
  color of each square of 4 mm may differ by up to 20 %. The page turned back must be the
  same in every pixel.
- A page with text comments may differ if the notice `comment_look_changed` names its file.

It also puts a picture on every page of these files and compares every dot around it with
both readers. A made-up file gets a real digital signature from OpenSSL. `pdfsig` says
"Signature is Valid." before `placePicture` and "Digest Mismatch." afterwards.

The script needs `pdfinfo`, `pdftotext`, `pdftoppm`, `pdfdetach`, `pdfsig` and `openssl`.
`--help` lists its options. You can also pass your own files.
