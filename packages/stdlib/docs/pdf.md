# Change PDF files

`@k2b/stdlib/pdf` checks a PDF file, changes the order of its pages, rotates them and puts pictures on them.
Every page of the file stays in the result. Bytes go in and bytes come out. It uses no network and no file system, and it runs in Bun, browsers and Web Workers.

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

const result = await pdf.rotatePages(scan, { degrees: 90, pages: [2] }); // scan is a Uint8Array
if (!result.ok) {
  console.error(result.error.code); // "PASSWORD_REQUIRED"
} else {
  await save(result.data.bytes);
  for (const notice of result.data.notices) console.log(notice.code);
}
```

| Function | What it does |
|---|---|
| `pdf.inspect(file)` | Tells protection, pages with size and rotation, form fields, signatures and attached files |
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

`fields` lists every field, also one that only a page shows. The `name` is empty if the file
gives the field no name, for example after a program removed the form but left its places on
the pages.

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
| PNG | All kinds work, also with transparency and interlaced ones. The page shows through where the picture is transparent. A rotation in the file (Exif) counts as in a JPEG. Chromium shows such a PNG the same way, but WebKit ignores the rotation. |
| JPEG | Works with gray, RGB and CMYK colors. If the camera was turned, the picture stands upright (Exif), as in a browser. |
| Other formats, 12-bit, lossless or arithmetic JPEG | `INVALID_PICTURE` |
| A file that is cut off or damaged | `INVALID_PICTURE`. A JPEG has no checksum, so a changed byte in the middle of its data is not always found. |

The picture keeps all of its dots, so it stays as sharp as the original when somebody prints
it. For a drawn signature, about 4 dots for each point give 300 dpi. A color profile stays
with the picture. Other data that a camera or a program wrote into it, such as the place of a
photo, does not get into the PDF.

### What changes in the file

Everything else on the page stays as it was. The content of the page is not rewritten: it only
gets something in front of it and behind it. Comments and form fields lie above the picture.
The text of the page stays, also below the picture, so do not use a picture to hide something.

- **Digital signatures.** If somebody signed the file with a certificate, the signature is no
  longer valid. The result has the notice `signature_invalidated` for each signed field. No
  such notice means that the file had no signature. Ask the person before you change a file
  for which `pdf.inspect` lists `signatures`.
- **Screen readers.** The picture has no description. If the file claims to meet `PDF/A` or
  `PDF/UA`, the notice `standard_unverified` says that nobody checked it again.

## Find out what was not kept

`notices` is data for your program. Your application writes the texts for people. Each
notice has a `code`. An empty list means that nothing in the table below happened.

| `code` | Further values | Meaning |
|---|---|---|
| `signature_invalidated` | `field` | The file was signed. The field stays, but the signature no longer fits the file. |
| `attachments_removed` | `files` | These files belonged to something that is not in the result, such as a part of a mailing. A name is empty if nothing in the PDF describes the file. |
| `bookmarks_removed` | `count` | The page of these bookmarks, or what their action names, is not in the result. |
| `links_removed` | `count` | These links and other actions named something that is not in the result, such as a page that another program took out. An action that names several things keeps the rest. Actions that start after a lost one still run. |
| `destinations_removed` | `count` | These named places lost their page, or one list of the file has the name twice for different pages. Then the first place stays. |
| `xfa_removed` | | The second description of the form (XFA) is gone. The normal fields stay. |
| `reading_order_unchanged` | | Screen readers still follow the old order of the pages. |
| `standard_unverified` | `standard` | The file says that it meets `PDF/A` or `PDF/UA`, for example `PDF/A-3B`. Nobody checked whether it still does with the picture. |
| `document_entry_removed` | `entry` | Another setting is gone, named as in the PDF standard. Examples are `Perms`, the rights of a signed file, and `DPartRoot`. An entry that the standard does not know is named after the part that had it, such as `Page.Example` or `Pages.Example`. `Private` means that data which a program stored for itself held or named a page or another part that is not in the result. The rest of this data stays. |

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

A link or a bookmark can name its page by a number that is larger than the number of pages, for
example because another program took pages out. It then leads nowhere, before and after, and there
is no notice.

If a file lists layers but does not say which of them are on, all of them are on, as viewers show
them.

### What is not copied

A result has one catalog and one list of pages, both new. Some objects refer to the old ones.
A signature, for example, can name the whole old document. Such a reference then leads to the
new part, or it is empty. Every object that nothing in the result refers to is taken out.

Some programs take out a page but leave it in the file, where no viewer shows it. The
result does not have such a page. Links, bookmarks and named places that lead to it are
reported. Tags that describe it stay, and so does everything else that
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

## Handle errors

Every function returns a [`Result`](./core.md#result). An error has a stable `code` and
a `status` for HTTP. There is never a partial result.

| `code` | `status` | Reason |
|---|---|---|
| `DAMAGED` | 422 | The file is no PDF, is cut off or contradicts itself |
| `PASSWORD_REQUIRED` | 422 | The file opens only with a password |
| `RESTRICTED` | 422 | The file is protected with an owner password |
| `UNSUPPORTED` | 422 | A program builds the pages when the file opens (dynamic XFA), or the file is packed or protected in an unknown way, for example with a certificate instead of a password |
| `PAGE_UNCLEAR` | 422 | `placePicture`: programs could read the content of the page in different ways, so the result would not be certain. The message names the page and the reason |
| `INVALID_PICTURE` | 422 | The picture is no PNG or JPEG, is cut off or damaged, or is a kind of JPEG that no PDF can show |
| `TOO_LARGE` | 413 | The file, the picture or their unpacked data are over a limit, the file repeats a page, a list, a dictionary or a value far more often than a real document does, or its parts overlap |
| `TOO_MANY_PAGES` | 413 | The file has more pages than `maxPages` |
| `INVALID_INPUT` | 400 | The call names no page, a page that does not exist, an impossible rotation, or a place that is not completely on the page |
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

`placePicture` also reads the content of the pages that get the picture. It has to know what
that content leaves open at its end, because an open scale or a hidden layer would change the
picture too. It refuses the call with `PAGE_UNCLEAR` and changes nothing when, for example:

- The content restores a state that it did not save.
- It holds a word that is no instruction, such as `q1`, or an instruction with too few values.
- It ends in the middle of an instruction, a text or a picture.
- The end of a picture inside the content is not certain, because its data holds bytes that look
  like the end as well.
- The page has several parts, and a text or a picture goes on from one part to the next.

Real files rarely do this. None of the 39 public files of our collection that open is refused.
To put a picture on such a page, open the file in a viewer and print it to a new PDF first.

Not all damage can be found. If a changed character gives another valid file, such as `80`
instead of `30` in a color, the functions copy what the file says now. They also do not
report a wrong file ID or a wrong position of an object that the result does not need.

## Limits

| Limit | Value | Change it with |
|---|---|---|
| Size of the file, with the picture | 100 MiB | `maxBytes` |
| Pages | 5000 | `maxPages` |
| Unpacked structure of the file, without page content, metadata and pictures | 16 MiB and 32 times the size of the file, at most 128 MiB | Fixed. If a part is packed several times, each time counts. |
| Unpacked PNG, for example 33 million dots with transparency | 128 MiB | Fixed |
| Unpacked content of the pages that get a picture | 16 MiB and 32 times the size of the file, and at most 128 MiB for one page | Fixed. If pages share content, it counts for each of them. If content is packed several times, each time counts. Each part of a content counts 64 bytes more. |
| Values and names in the structure of the file, and rows of its tables | 1 million, and 4 for each byte of the file | Fixed. Four letters of a long name, text or number count as one value. |
| One object, for example a list | 1 million of these values | Fixed. A text can have 4 million letters. |
| Bytes that the functions read, also when they read a part again | 1 MiB, and 8 times the size of the file with its unpacked structure | Fixed. It stops a file whose parts overlap. |
| Everything that the result gets from the file, before it is packed. For `inspect`, the list of attached files | 32 MiB and twice the size of the file with its unpacked structure | Fixed. It stops a small file whose pages all get the same long label. |
| Places in which a file shows one and the same page | 100 | Fixed. A file that shows it more often is `TOO_LARGE`. Copies of a page count as pages of their own. |
| Levels of form fields below each other | 1000 | Fixed. A deeper file is `DAMAGED`. |

```ts
await pdf.rotatePages(file, { degrees: 90 }, { maxBytes: 20 * 1024 * 1024, maxPages: 200, signal: controller.signal });
```

The input and the result are in memory at the same time.

The functions pause between steps, so other work can run. An `AbortSignal` takes effect
at the next pause. One step blocks its thread for this long:

| Input | Longest step |
|---|---|
| 500 pages of text, 0.2 MB | 0.05 s |
| 585 pages with many drawings, 8 MB | 0.2 s |
| 585 pages with many drawings, 26 MB | 0.4 s |
| 300 pages with 120,000 links, 2 MB | 0.3 s |
| A PNG with transparency, 1200 x 400 dots | 0.1 s |
| A PNG with transparency, 4000 x 1500 dots | 0.3 s |
| A photo as a PNG with transparency, 4000 x 3000 dots, 22 MB | 3.8 s |
| The same photo without transparency | 0.1 s |

These are the highest values from Bun, Chromium and WebKit on one server. A phone is
slower. The whole call takes longer than one step: 4 to 10 seconds for the 120,000 links,
because the time grows with the number of objects in a file.

A PDF keeps transparency apart from the colors, so such a PNG is packed again in one step. If
people can choose any photo, call `placePicture` in a worker or make the photo smaller first.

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

self.onmessage = async ({ data: file }: MessageEvent<Uint8Array>) => {
  self.postMessage(await pdf.rotatePages(file, { degrees: 90 }, { maxBytes: 20 * 1024 * 1024 }));
};
```

```ts
// page.ts
import type { PdfFile, PdfResult } from "@k2b/stdlib/pdf";

/** Gives undefined when the work takes longer than `time` milliseconds or the worker fails. */
export const rotate = (file: Uint8Array, time = 30_000) =>
  new Promise<PdfResult<PdfFile> | undefined>((resolve) => {
    const worker = new Worker(new URL("./pdf-worker.ts", import.meta.url), { type: "module" });
    const end = (result?: PdfResult<PdfFile>) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(result);
    };
    const timer = setTimeout(end, time);
    worker.onmessage = ({ data }) => end(data);
    worker.onerror = () => end();
    worker.postMessage(file);
  });
```

A page cannot limit the memory of its worker. If a worker takes too much, the browser can
end the whole tab. So keep `maxBytes` low there. If the tab must stay open whatever the
file is, change files from strangers on a server.

Results and errors are plain data, so they pass between threads unchanged.

## What it does not do

- It does not join files or take pages out.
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
long text in thousands of places must end with `TOO_LARGE`. A table puts twelve kinds of long
values into eleven kinds of places and runs every function on each file. The result must stay
small, and each value may be decoded only a few times. For long lists and dictionaries that
many links, files, pages or fields share, a test counts how many parts the functions look at.

Small files that were built to do harm belong to the collection as well: thousands of old states,
objects or numbers in one line, damaged objects that many places name, protected files with
numbers between their objects, and one long packed value of each type. A test counts the bytes
that the reader takes. A file of four times the size may take about four times as many, or it
ends with `TOO_LARGE`. The examples for a server and for a page run as they are printed here.

A list in the test names
every regular expression that repeats something, so a new one needs a test of its time.

A table in the code says for each setting of a document what happens to it. A test rotates and
reorders a file with this setting, and compares the setting and the notices with the table. A
setting without such a test fails. Further tests go through every key that a form field can
have, and through every place where a PDF names a page by its number.

Another test puts each kind of action that can name a page, or something on it, into every place
where an action can stand. An action that lost its target must be reported.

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

It also puts a picture on every page of these files and compares every dot around it with
both readers. The instructions of each page, as pdf.js reads them, must be the old ones with
only the picture around them. A test in this package checks the same with 800 pages that are
made at random: they hold words without a space between them, damaged bytes, streams that are cut
anywhere, and pictures whose data looks like instructions. Each of them ends in the same page
with the picture or in `PAGE_UNCLEAR`. A made-up file gets a real digital signature from OpenSSL. `pdfsig` says
"Signature is Valid." before `placePicture` and "Digest Mismatch." afterwards.

The script needs `pdfinfo`, `pdftotext`, `pdftoppm`, `pdfdetach`, `pdfsig` and `openssl`.
`--help` lists its options. You can also pass your own files.
