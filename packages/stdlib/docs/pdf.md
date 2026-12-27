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

`fields` lists every field, also one that only a page shows. The `name` is empty if the file
gives the field no name, for example after a program removed the form but left its places on
the pages. `append` accepts a file behind another one only if this list is empty.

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
notice has a `code`. After `append` it also has `document`, the position of the file in the
call, counted from 0. An empty list means that nothing in the table below happened.

Some codes only `append` can give. The table says which ones. So its notices have a type of
their own, `PdfAppendNotice`. The notices of the other functions are of the type `PdfNotice`.

Before a function returns, it compares each file with the result. If something is gone or
different and no notice names it, there is no result, and the call ends with `UNSUPPORTED`.
[Changes without a notice](#changes-without-a-notice) lists the few exceptions.

| `code` | Further values | Meaning |
|---|---|---|
| `signature_invalidated` | `field` | The file was signed. The field stays, but the signature no longer fits the file. |
| `comment_look_changed` | | Only `append`: Text comments of this file may look different. They have no stored look, so viewers draw them with a font of the form, and only the first file keeps its form. |
| `attachments_removed` | `files` | These files belonged to something that is not in the result, such as a tag of an appended file. |
| `bookmarks_removed` | `count` | The page of these bookmarks, or what their action names, is not in the result. |
| `links_removed` | `count` | These links and other actions, also those of bookmarks, named something that is not in the result, such as an article or a tag without a page in an appended file. When you append, this is also for a link to a named place that its own file does not have. When you append, this is also for actions that could act on another file: one that resets, sends, fills or hides form fields and stands in an appended file, one that finds a movie by its title, and every kind of action that the PDF standard does not know. An action that names several things keeps the rest. Actions that start after a lost one still run. |
| `destinations_removed` | `count` | These named places lost their page, another file uses the same name, or one list of the file has the name twice for different pages. Links and bookmarks of the file still work. |
| `xfa_removed` | | The second description of the form (XFA) is gone. The normal fields stay. |
| `tags_removed` | | Only `append`: The tags for screen readers of an appended file are gone. |
| `reading_order_unchanged` | | Screen readers still follow the old order of the pages. |
| `metadata_removed` | | Only `append`: Title, author and other data about an appended file are gone. |
| `document_entry_removed` | `entry` | Another setting is gone, named as in the PDF standard. Examples are `Names.JavaScript`, `ViewerPreferences` and `Lang`. An entry that the standard does not know is named after the part that had it, such as `Page.Example` or `Pages.Example`. `Private` means that data which a program stored for itself held or named a page or another part that is not in the result. The rest of this data stays. |
| `document_entry_shared` | `entry` | Only `append`: A setting or an action of this file now also counts for the pages of the other files. The [table below](#what-each-file-brings) says what that changes. |
| `standard_unverified` | `standard` | Only `append`: The first file claims to meet `PDF/A` or `PDF/UA`, for example `PDF/A-3B`. Nobody checked whether the result does. |
| `multiple_invoices` | `files` | Only `append`: The result holds more than one electronic invoice. Do not send it as one. |

### What each file brings

A PDF has many settings that count for the whole document. When you append, only one file
can bring them. This table says what happens to each part:

| Part | In the result | Notice |
|---|---|---|
| Pages, comments, links, attached files, bookmarks, layers and page labels | From all files | |
| Form fields | From the first file, unchanged. If another file has a field, `append` refuses with `FORM_NOT_FIRST` or `SEVERAL_FORMS`. | |
| Links that name only the end of an address, when the file says how it starts (`URI`) | They get the full address, so they open the same page as before. | `document_entry_removed` if there is no full address |
| Links to another file or program, when the file also says how addresses start (`URI`) | They keep the name of the file. Some viewers, such as pdf.js, used the start for these links as well. There they no longer open. | `document_entry_removed` with `URI`, if the link names no full address |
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
| Name of the list of layers, the program that made it and which layers it shows (`Name`, `Creator` and `ListMode` in `OCProperties.D`), and other views of the layers (`OCProperties.Configs`) | From the first file with layers. Every layer keeps its own name and is on or off as before. | `document_entry_removed` for the other files |
| Fonts and settings of a form without fields (`AcroForm.DR`, `AcroForm.DA`, `AcroForm.Q`, `AcroForm.NeedAppearances`) | From the first file | `document_entry_removed` for the other files |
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
  `pdf.inspect` lists the fields of a file, also those without a name.
- A name of a place or an attached file never finds something in another file. Only
  scripts can still do that.
- If two attached files have the same name, both stay. Links open the file of their own document.
- Comments go with their page.
- Viewers show all layers of a file that has no list of layers, or a list without a view that says
  which of them are on. This is how pages look that another program took out of a larger file. In the
  result, these layers are on. If another file has such a list and a view, the result lists them all.
  A layer can also say that it is off on the screen or on paper (`Usage`), such as a header that is
  only printed. In a list, some viewers would follow that. So it goes, and the notice is
  `document_entry_removed` with `OCProperties.OCGs.Usage`.
- Content can also ask for a layer that is off (`OCMD` with `AnyOff`, `AllOff` or `Not`). If the
  file has no list and no view for this layer but another file has them, some viewers would hide
  that content. `append` then refuses with `UNSUPPORTED`. The file alone, or with files without
  layers, works.
- A view can name a layer that is not in the list of its file. This entry goes, and the notice is
  `document_entry_removed` with `OCProperties.D.ON` or `OCProperties.D.OFF`.

### When pages move

Links, bookmarks, named places, page labels and the page at which the document opens follow
their page. A PDF can also say which pages the print dialog selects at first
(`PrintPageRange`). `reorderPages` removes this setting when a page moves, and reports
`document_entry_removed` with `ViewerPreferences.PrintPageRange`.

A page label counts from a whole number of 1 or more, as digits, Roman numerals or letters. If a file
has anything else there, viewers such as pdf.js show none of its labels. The functions leave such a
value out and report `document_entry_removed` with `PageLabels.St` for the number or `PageLabels.S`
for the kind. The label then counts from 1, or it shows only its fixed text. If something other than a
label stands in the list, the label is empty, and the entry is `PageLabels.Nums`.

A PDF for a mass mailing (PDF/VT) says for each recipient at which page the letter starts and
ends. When a page moves, a page of another recipient could stand in between. So `reorderPages`
then removes these parts, also if they would still fit, and reports `document_entry_removed` with
`DPartRoot`.

A setting or an entry of a page that the PDF standard does not know could name pages by their
old number. When a page moves, it is removed and reported as `document_entry_removed`. When you
append several files, this happens in all of them, also in the first one.

A link or a bookmark can name its page by a number that is larger than the number of pages, for
example because another program took pages out. It then leads nowhere. `append` removes such a
target, because the number could now mean a page of another file. The notices are the same as
for a page that is gone: `links_removed`, `bookmarks_removed` and `destinations_removed`.

Since PDF 2.0, a link, a bookmark or a named place can also name a tag for screen readers in
place of a page. The tags of an appended file are not in the result, so such a target then leads
to the page of the tag. If the tag names no page, the target is removed with the same notices.

### What is not copied

A result has one catalog and one list of pages, both new. Some objects refer to the old ones.
A signature, for example, can name the whole old document. Such a reference then leads to the
new part, or it is empty. Every object that nothing in the result refers to is taken out.

Some programs take out a page but leave it in the file, where no viewer shows it. The
result does not have such a page. Links, bookmarks and named places that lead to it are
reported. Tags of the first file that describe it stay, and so does everything else that
the document still refers to. So a result may still tell something about a page that
another program took out.

Programs can store data of their own in a PDF, for example as `PieceInfo`, as properties of
marked content, or under a name of their own in any object. This data stays as it is,
whatever words it uses. A page, link or tag that it names keeps its meaning. There are three
exceptions, each with a notice:

- A page that was taken out of the document goes, also when only such data still names it.
  Something counts as a page if it says so (`Type` is `Page`) and has a size, content or a
  place in the list of pages. Without that type it needs both a size and content, or a place in
  the list. Older versions of the catalog, the list of pages, the bookmarks and the root of the
  tags go as well. The notice is `document_entry_removed` with `Private`.
- The content of an attached file that no description in the PDF names goes, because nobody
  could find it in the result. `attachments_removed` then has an empty name.
- The list of pages, the page numbers, the named places, the list of attached files and the
  trailer are written anew, by every function. So data that a program added to one of them
  goes. The notice is `document_entry_removed`, for example with `Pages.Example` or
  `Trailer.Example`. An entry at the top of the list of pages stays when you only rotate pages.
  When you append, all of this also holds for the lists of bookmarks and layers of the other
  files, and for `URI`.

### Changes without a notice

These things differ in the result, but a person who reads it misses nothing:

- The lists of pages, bookmarks, names and page numbers have a new order inside.
- An empty list or an empty setting can be missing. So can a page label for a page that the file
  does not have, for example at the position -1 or 0.5.
- A reference that only leads back to a page which another program took out is empty.
- When you append, a relative link gets its full address, and a link names the new key of an
  attached file or the new number of a page.
- The numbers that connect a page with tags go from an appended file that has no tags.
- The mark that asks programs to only add to a signed file (`SigFlags`) goes, because the result
  is a new file.
- If an appended file says the same as the first one in a setting that names nothing in its
  file, only one of the two is there.

## Handle errors

Every function returns a [`Result`](./core.md#result). An error has a stable `code` and a
`status` for HTTP. An error of `append` also has `document` if one file is the reason.
There is never a partial result.

| `code` | `status` | Reason |
|---|---|---|
| `DAMAGED` | 422 | The file is no PDF, is cut off or contradicts itself |
| `PASSWORD_REQUIRED` | 422 | The file opens only with a password |
| `RESTRICTED` | 422 | The file is protected with an owner password |
| `UNSUPPORTED` | 422 | A program builds the pages when the file opens (dynamic XFA), or the file is packed or protected in an unknown way, for example with a certificate instead of a password. Also when something in the file would be lost or changed and no notice can name it. The message then says where it stands. One example is a form that lists a field below another field which does not know it. |
| `TOO_LARGE` | 413 | The files or the unpacked data are over a limit, the file repeats a page, a list, a dictionary or a value far more often than a real document does, or its parts overlap |
| `TOO_MANY_PAGES` | 413 | The files have more pages than `maxPages` |
| `FORM_NOT_FIRST` | 422 | Only `append`: One file has form fields and is not the first one. Put this file, `document`, first. |
| `SEVERAL_FORMS` | 422 | Only `append`: More than one file has form fields, and only one can. `document` is the second of them. |
| `INVALID_INPUT` | 400 | The call names no file, a page that does not exist or an impossible rotation |
| `ABORTED` | 408 | The signal stopped the work |
| `UNAVAILABLE` | 503 | `@cantoo/pdf-lib` is not installed |

These functions are stricter than a PDF viewer. A viewer guesses when the table of
contents of a damaged file is wrong, and it may show too few pages. These functions
refuse the file with `DAMAGED`. Opening it in a viewer and printing it to a new PDF often
helps.

They refuse a file when, for example:

- A table or an object does not stand where the file says.
- A table names an older part or a size that cannot be right.
- An object stands in the file, but no table lists it, or only with another generation number.
- A number, a word, a reference, an object or a stream does not end where it should.
- The number of pages, a page box or the order of the bookmarks is wrong.
- A page or its content is missing, or the page tree contains itself.
- A list of names, attached files or page numbers has no entries, or a key without a value.

Not all damage can be found. If a changed character gives another valid file, such as `80`
instead of `30` in a color, the functions copy what the file says now. They also do not
report a wrong file ID or a wrong position of an object that the result does not need.

## Limits

| Limit | Value | Change it with |
|---|---|---|
| Size of all files of a call | 100 MiB | `maxBytes` |
| Pages of all files of a call | 5000 | `maxPages` |
| Unpacked structure of one file with the metadata of the document, without page content and pictures | 16 MiB and 32 times the size of the file, at most 128 MiB | Fixed. If a part is packed several times, each time counts. |
| Values and names in the structure of one file, and rows of its tables | 1 million, and 4 for each byte of the file | Fixed. Four letters of a long name, text or number count as one value. |
| One object, for example a list | 1 million of these values | Fixed. A text can have 4 million letters. |
| Bytes that the functions read, also when they read a part again | 1 MiB, and 8 times the size of the file with its unpacked structure | Fixed. It stops a file whose parts overlap. |
| Everything that the result gets from one file, before it is packed. For `inspect`, the list of attached files | 32 MiB and twice the size of the file with its unpacked structure | Fixed. It stops a small file whose links all get the same long address. |
| Places in which a file shows one and the same page | 100 | Fixed. A file that shows it more often is `TOO_LARGE`. Copies of a page count as pages of their own. |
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
slower. The whole call takes longer than one step, because the time grows with the number of
objects in a file. The 120,000 links took about 10 seconds and two such files about 20 seconds.
While the server had a lot of other work, they took up to 17 and 25 seconds.

### Read files from strangers in a process of their own

Someone can build a small file that costs much more time and memory than a normal one. The
functions count the bytes that they read and the parts that they find, and they refuse such
a file with `TOO_LARGE`. The limits grow with the size of the file. So a lower `maxBytes`
helps, but it promises no time and no memory. An `AbortSignal` does not help either while
one step blocks the thread. In our tests, files of 4 KB to 4 MB with one very long value blocked
their thread for up to 2 seconds and used up to 0.8 GB of memory. A larger file can cost more.

So read files from strangers in a process or a worker of their own, and end it from outside
when it takes too long or too much memory.

On a server, start a process with a limit for both. This example is for Bun on Linux:

```ts
// pdf-process.ts
import { pdf } from "@k2b/stdlib/pdf";

const file = await Bun.stdin.bytes();
const result = await pdf.rotatePages(file, { degrees: 90 });
if (result.ok) await Bun.write(Bun.stdout, result.data.bytes);
console.error(JSON.stringify(result.ok ? result.data.notices : result.error));
process.exit(result.ok ? 0 : 1);
```

```ts
// server.ts
import { fileURLToPath } from "node:url";

/** At most 1 GiB of memory, in KiB, and 30 seconds. */
const MEMORY = 1024 * 1024;
const TIME = 30_000;

export const rotate = async (file: Uint8Array) => {
  const script = fileURLToPath(new URL("./pdf-process.ts", import.meta.url));
  const child = Bun.spawn(["/bin/sh", "-c", `ulimit -d ${MEMORY} && exec "$@"`, "sh", process.execPath, script], {
    // The process gets no secrets of the server. The second value keeps Bun from reserving memory that it does not use.
    env: { PATH: process.env.PATH, MIMALLOC_ARENA_EAGER_COMMIT: "0" },
    stdin: file,
    stdout: "pipe",
    stderr: "pipe",
    timeout: TIME,
    killSignal: "SIGKILL",
  });
  const [bytes, message, code] = await Promise.all([child.stdout.bytes(), child.stderr.text(), child.exited]);
  // Bytes of a process that did not end well are no whole file.
  return code === 0 ? { ok: true as const, bytes, notices: message } : { ok: false as const, message };
};
```

If the process reaches a limit, it ends without a result, and `rotate` returns `ok: false`.
Limit how many of these processes run at the same time as well. A container with a memory
limit does the same job on other systems.

### Use a worker in a page

In a page, run long files and files from strangers in a worker. Typing and scrolling stay
smooth, and `terminate()` ends the work at any time, also in a step that blocks.

```ts
// pdf-worker.ts
import { pdf } from "@k2b/stdlib/pdf";

self.onmessage = async ({ data: files }: MessageEvent<Uint8Array[]>) => {
  self.postMessage(await pdf.append(files, { maxBytes: 20 * 1024 * 1024 }));
};
```

```ts
// page.ts
import type { PdfAppendResult } from "@k2b/stdlib/pdf";

/** Gives undefined when the work takes longer than `time` milliseconds or the worker fails. */
export const append = (files: Uint8Array[], time = 30_000) =>
  new Promise<PdfAppendResult | undefined>((resolve) => {
    const worker = new Worker(new URL("./pdf-worker.ts", import.meta.url), { type: "module" });
    const end = (result?: PdfAppendResult) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(result);
    };
    const timer = setTimeout(end, time);
    worker.onmessage = ({ data }) => end(data);
    worker.onerror = () => end();
    worker.postMessage(files);
  });
```

A page cannot limit the memory of its worker. If a worker takes too much, the browser can
end the whole tab. So keep `maxBytes` low there. If the tab must stay open whatever the
file is, change files from strangers on a server.

Results and errors are plain data, so they pass between threads unchanged.

## What it does not do

- It adds and checks no signatures.
- It does not remove passwords or repair damaged files.
- It does not check whether a result meets PDF/A or is a valid electronic invoice.
- It does not change the order of the tags when pages move.
- It does not change scripts. A script that names a page or an attached file still uses the
  old number or name.

## How it is tested

The tests build difficult files in code: forms, attached files, signatures, rotated and
mixed pages, page boxes, bookmarks, layers, tags, shared lists, texts in different
encodings, passwords, objects that name the whole document, damaged files and 500 pages.
Every function runs on every file, and `pdfjs-dist` reads each result. Each file is joined
with two others in front and behind. Text, page size,
rotation, fields, attached files, bookmarks, links, labels and layers must match the
input, and every page must draw the same as before. In Chromium and WebKit the
functions must give the same bytes as in Bun.

One test makes long lists of eight kinds in two sizes. Another one puts long rows of zeros,
digits, spaces and open brackets into different places of a file. The time may only grow
with the size, and an `AbortSignal` must stop the work in between. Small files that use one
long text in thousands of places must end with `TOO_LARGE`. A table puts twelve kinds of long
values into eleven kinds of places. The functions take turns on these files, so every value
and every place meets all of them. The result must stay small, and each value may be decoded
only a few times. For long lists and dictionaries that
many links, files, pages or fields share, a test counts how many parts the functions look at.

Small files that were built to do harm belong to the collection as well: thousands of old states,
objects or numbers in one line, damaged objects that many places name, protected files with
numbers between their objects, and one long packed value of each type. A test counts the bytes
that the reader takes. A file of four times the size may take about four times as many, or it
ends with `TOO_LARGE`. The examples for a server and for a page run as they are printed here.

A list in the test names
every regular expression that repeats something, so a new one needs a test of its time.

Files with text comments that have no stored look are appended to files with and without a
form. Only the notice `comment_look_changed` allows a page to look different.

A table in the code says for each setting of a document what happens to it. A test appends a
file with this setting to a plain one, in both orders, and compares the setting and the
notices with the table. A setting without such a test fails. The table also says whether a value
names something of its own file, and the test appends every such file to itself. The kinds
of action have such a table and such tests as well. Further tests go through every key that
a form field can have, and through every place where a PDF names a page by its number.

Nothing may disappear without a word, so three things look for it. The code writes down at each
place what it leaves out or changes, with the notice for it. Before it returns the result, a
comparison that does not know how the result was made goes through both and refuses what has no
notice. A test then takes parts out of the copy on purpose, and each time the call must end with
`UNSUPPORTED`. Another test walks through everything that the pages, bookmarks, names and settings
of each file reach, and looks for it in the result. It shares no code with the functions. It runs
on every file in both orders, as it is and with an unknown entry in every dictionary.

Page labels and layers stand in lists that all files share, and one wrong value there can change the
pages of another file. So the comparison reads the labels of the result page by page, and works out for
all content of a layer whether viewers show it, in each file and in the result. The test that shares no
code does the same with the labels that pdf.js shows, and with every layer that a page uses in its
content, forms, comments and patterns. The collection has pages that `qpdf` and `pypdf` took out
of a file with layers.

Another test puts each kind of action that can name a page, or something on it, into every place
where an action can stand, and appends the file. An action that lost its target must be
reported.

`bun run test:pdf-collection` adds 44 public files and Poppler as a second reader. It joins
every file with four others in front and behind, not only with two. Files with layers are also
joined with each other, in both orders. The script compares a picture of every page at 96 dpi:

- A page that did not turn must be the same in every pixel.
- A page that turned is drawn anew, and the edges of small letters differ. The mean
  color of each square of 4 mm may differ by up to 20 %. The page turned back must be the
  same in every pixel.
- A page with text comments may differ if the notice `comment_look_changed` names its file.

The script needs `pdfinfo`, `pdftotext`, `pdftoppm` and `pdfdetach`. `--help` lists its
options. You can also pass your own files.
