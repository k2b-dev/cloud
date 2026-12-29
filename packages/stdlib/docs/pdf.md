# Change PDF files

`@k2b/stdlib/pdf` checks a PDF file, takes out pages, splits it, joins files, changes the order of
pages and rotates them. Bytes go in and bytes come out. It uses no network and no file system, and it runs in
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
| `pdf.extractPages(file, pages)` | Makes a file with only these pages, in this order |
| `pdf.split(file, parts)` | Makes one file for each list of pages |
| `pdf.append(files)` | Makes one file with all pages of the first file, then all pages of the next one, and so on |
| `pdf.reorderPages(file, order)` | Changes the order. `order` names every page once. |
| `pdf.rotatePages(file, { degrees, pages })` | Turns pages by 90, 180 or 270 degrees clockwise from how they lie now. Without `pages` it turns all. |

Page numbers start at 1. A list may not name a page twice. To remove pages, pass the others to
`extractPages`. A page can stand in several parts of a `split`:

```ts
const parts = await pdf.split(file, [[1], [2, 3], [1, 4]]);
if (parts.ok) parts.data[1]; // The bytes and the notices of the file with pages 2 and 3
```

See [Join files](#join-files) for what several files cannot share.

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

## Find out what was not kept

`notices` is data for your program. Your application writes the texts for people. Each
notice has a `code`. An empty list means that nothing in the table below happened.

| `code` | Further values | Meaning |
|---|---|---|
| `signature_invalidated` | `field` | The file was signed. The field stays, but the signature no longer fits the file. |
| `form_fields_removed` | `count`, `fields` | Only pages that you left out show these fields. Only `extractPages` and `split` report this. |
| `layers_removed` | `count`, `layers` | Nothing on the pages of the result uses these layers. Only `extractPages`, `split` and `append` report this. |
| `comment_look_changed` | | Text comments of this file have no stored look. Viewers draw them with a font of the form, and only the first file keeps its form, so they may look different. Only `append` reports this. |
| `attachments_removed` | `count`, `files` | These files belonged to something that is not in the result, such as a page or a part of a mailing. They are gone even if the document lists them too. A name is empty if nothing in the PDF describes the file. |
| `bookmarks_removed` | `count` | The page of these bookmarks, or what their action names, is not in the result. |
| `links_removed` | `count` | These links and other actions named something that is not in the result, such as a page that another program took out. The same goes for a comment, a video or a field that such an action shows, plays or resets. An action that names several things keeps the rest. Actions that start after a lost one still run. |
| `destinations_removed` | `count` | These named places lost their page, or one list of the file has the name twice for different pages. Then the first place stays. |
| `xfa_removed` | | The second description of the form (XFA) is gone. The normal fields stay. |
| `reading_order_unchanged` | | Screen readers still follow the old order of the pages. |
| `document_entry_removed` | `entry` | Another setting is gone, named as in the PDF standard. Examples are `Perms`, the rights of a signed file, and `DPartRoot`. An entry that the standard does not know is named after the part that had it, such as `Page.Example` or `Pages.Example`. `Private` means that data which a program stored for itself held or named a page or another part that is not in the result. The rest of this data stays. After `extractPages` and `split`, an entry of any other object is named after its kind, such as `Annot.IRT` for a comment that answers another one. `StructTreeRoot` means that the structure for screen readers is gone, see [When you leave out pages](#when-you-leave-out-pages). |

`count` says how many fields, layers or files were lost. The list beside it has all their names, but in
`extractPages` and `split` it ends after the first 1,000. So tell people the number, and show the names as
examples.

A page takes its pictures and fonts from the nearest list in the file: its own, or one of a
level above it. Some files have both, and a level above has more. The PDF standard and Poppler
look only at the nearest list, but pdf.js, the viewer in Firefox, joins them. The result keeps
the nearest list and reports `document_entry_removed` with `Page.Resources`.

A program can write an entry with a value of the wrong kind, such as a text where the standard asks
for a number. The functions keep such a value, name the entry in a notice, or refuse the file with
`DAMAGED` or, if you leave out pages, with `UNSUPPORTED`. They never go on as if the entry was not there.

Each notice of `append` also has `document`, the position of the file in your list, counted from 0. A notice
without it is about all files.

### When you leave out pages

`extractPages` and `split` keep what the remaining pages show and what describes the document as a
whole. What belongs only to the other pages is not in the result, also not hidden:

- Pictures, fonts and texts. Many programs write one list of pictures and fonts for all pages. The
  functions read what each remaining page draws and keep only the entries that it names. The lists
  of the form and of its fields keep the fonts that a remaining field names, and what the look of
  such a field uses. If a list of the form is the only one that has a font, the font stays.
- Comments, links and form fields on these pages. A field with a place on a remaining page stays,
  with its value. So does a field above it, but without its own place on a page that is gone.
- Bookmarks, named places and layers.
- Attached files that something on these pages shows, also if the document lists them again, as
  PDF/A-3 files do. A file stays as long as one of its pages does.

The functions follow only entries whose meaning they know from the PDF standard, and only if an
object of the right kind is there. Any other entry can stay if it holds numbers, names and texts. If
it leads to something else, it goes, because that could belong to another page. The notice is
`document_entry_removed`.

A few files write something that belongs to a page in a form that the standard does not allow. Then
nobody can tell to which page it belongs, and `extractPages` and `split` refuse the file with
`UNSUPPORTED`. This happens with:

- an object that is nothing but a reference to another object,
- a comment without a kind (`Subtype`),
- a layer that the settings for layers name, but the list of layers does not,
- a value of another kind in the place of a list of pictures, fonts, fields or layers,
- texts for buttons (`Opt`) that stand above several fields, or a field with such texts that does not list
  all its buttons, if a button goes or a place in the list is empty,
- content of a page that lies in another file.

`reorderPages` and `rotatePages` accept these files, because all pages stay together.

A layer stays if a remaining page uses it, if a bookmark that stays or the action at the start switches
it, or if it is the title of a group with such a layer. A file
with a list of layers keeps a list, even an empty one, because without it viewers would show what a
rule about layers hides.

**The structure for screen readers is lost when you leave out pages.** A PDF can have tags that say what is a
heading, a list or a table, in which order to read the page, and what a picture shows. All of them stand in one
tree for the whole document, and one tag can describe several pages. So `extractPages` and `split` leave out
the whole tree, also if it is damaged. The notice is `document_entry_removed` with `StructTreeRoot`. A
screen reader then reads the result like a file that never had tags. The original keeps its structure, so
offer it to people who need it.

- The result no longer says that it has tags (`Marked`). Its metadata can still claim that it is accessible, for
  example as PDF/UA.
- An attached file that only a tag shows goes with the tags, also if the document lists it. The notice is
  `attachments_removed`.
- A link that only names a tag, and no page, is lost. The notice is `links_removed`.

If the result has all pages of the file, the tags stay.

Radio buttons and check boxes can have a text for each button in one list (`Opt`). It loses the same places as
the list of the buttons, also those that are empty in the file because a program deleted the button. If the
value names no button that stays, it becomes `Off`, and the notice is `document_entry_removed` with `Annot.V`.
The notice is the same if the first of several buttons with the same name goes, and the next one has another text.
For the value that a reset gives back, it is `Annot.DV`. `reorderPages` and `rotatePages` do the same with
empty places.

Some of these lists have no text for a button, or fewer texts than buttons. Viewers then read the number that
turns the button on, such as `/1`, as a position in the list, or take the text of another button with the same
name. In the shorter list, this would be another text. If the value of a button would change this way,
`extractPages` and `split` refuse the file with `UNSUPPORTED`. `reorderPages` and `rotatePages` give the notice
`document_entry_removed` with `Annot.Opt`, and also `Annot.V` if it is the value of the field. A field with a text
for each button is never refused for this.

If an action loses its target, the actions after it (`Next`) still run, however the file writes them. A
bookmark that jumps to a page that is gone goes with all its actions.

These parts of a document can hold something of any page. So they always go, with a notice:

- the articles (`Threads`) and the parts of a mailing (`DPartRoot`),
- private data of programs in the document (`PieceInfo`),
- certificates for signatures (`DSS`),
- the sources of web pages (`SpiderInfo`),
- lists of names for scripts, such as `Names.Templates`.

This stays, even if it was made from a page that is gone:

- The title, the author and other metadata. Some programs put a small picture of the first page there.
- The settings of the document, and attached files and fields that belong to no page.
- The name and the value of a field that also has a place on a remaining page, and the title of a
  bookmark or a group of layers that stays for the ones below it.
- Scripts, also one that names a field of a page that is gone. The functions do not read scripts.
- A picture or font that a remaining page names, but does not draw.

Read these parts with another tool if a file must not tell anything about the pages that you left out.

### Join files

```ts
const joined = await pdf.append([letter, terms, invoice]);
if (!joined.ok) {
  joined.error.code; // "FORM_NOT_FIRST"
  joined.error.document; // 1: the file with the terms has form fields
} else {
  joined.data.notices; // [{ document: 1, code: "document_entry_removed", entry: "Metadata" }]
}
```

The result has all pages of all files in the order of your list. The same file can stand in the list
several times. With only one file, `append` keeps everything, as `rotatePages` does.

With two or more files, each file is treated as in [When you leave out pages](#when-you-leave-out-pages), although
all its pages stay. So the same parts go with a notice, and the same files are refused.

**These parts of all files stay**, also if two files use the same name for different things:

- Pages with their comments, links and layers. Each link leads to its own page or attached file, as before.
- Attached files. A second file with the same key gets a new key, such as `data.csv (2)`. Its file name stays.
- Bookmarks, one file after the other.
- Named places. A second place with the same name becomes `name (2)`. Links in the result do not need these names, but a
  link from outside, such as `file.pdf#name`, finds the place of the first file that has it.
- Page labels. If only some files have labels, the pages of the others count 1, 2, 3.

**These parts come from the first file.** A document has them only once: title, author and other metadata, language,
settings for viewers and for printing, color profiles of the document, the page at which it opens, and the scripts that run
when it opens, closes or prints. They then count for all pages of the result. A notice names each of them that a
later file had, unless it says the same as in the first file. An action other than a script never counts as the same,
because the same words can lead to another page in each file.

**These parts always go**, also from the first file, with a notice:

- The structure for screen readers (`StructTreeRoot`). There is one notice for all files, and only if a file had tags. The
  result does not say that it has tags. Keep the original files for people who need the structure.
- What `extractPages` removes from every file, such as articles, private data of programs and certificates for signatures.
- The setting that shows a list of attached files in place of the pages (`Collection`).
- The common start of relative links (`URI`). Each such link gets its whole address.
- Other views of the layers (`OCProperties.Configs`). The normal view says for each layer whether it is on, as in its own file.

**Only the first file can have form fields.** If a later file has some, the call ends with an error, and `document` says which file it
is. `FORM_NOT_FIRST` means that it works when this file comes first. `SEVERAL_FORMS` means that the first file has fields as
well. Two forms can use the same name for different fields, and `append` does not join them.

Some links depend on the document around them:

- A link that led nowhere in its own file, such as one to an unknown name, is removed with `links_removed`. In the
  result it could lead to a page of another file.
- An action of a later file that resets, sends or fills a form, or that names a field by a text, is removed with
  `links_removed`. It could now act on the first file.
- An action that switches a layer is removed with `links_removed` if the list of layers in its own file does not have this layer.
  It did nothing there, and could do something in the result.
- A link into an attached file works as before. One that goes on from there, to a file inside it or back to the document, is
  removed with `links_removed`. So is an action of a kind that the PDF standard does not have.
- A link to the first or the last page (`FirstPage`, `LastPage`) leads to that page of its own file. A link to the next or the
  previous page goes on into the file beside it.
- Scripts work on the whole result. A page number in them counts from the first page of the result.

Viewers hide layers only if a document has a view and a list with at least one layer. If one file has them and another one does
not, the result needs them for all. So `append` refuses a few files with `UNSUPPORTED`, because parts of them would appear or
disappear beside the other files:

- A file with a rule or a group of layers that does not show everything while all layers are on, if viewers hide layers in the
  result and not in the file alone, or the other way round.
- A file with a rule or a group that names something that is no layer, if viewers hide layers in the file or in the result.
- A file with something else than layers in its list, if one of its layers is off. Viewers do not agree about such a list.

`append` does not check whether the result still meets a standard such as PDF/A. An electronic invoice that you put in front keeps its
metadata and its attached XML file, but the result also has the other pages.

### When pages move

Links, bookmarks, named places, page labels and the page at which the document opens follow
their page. A PDF can also say which pages the print dialog selects at first
(`PrintPageRange`). This setting is removed when a page moves, and the notice is
`document_entry_removed` with `ViewerPreferences.PrintPageRange`. Every section here is about
`extractPages` and `split` as well, because the pages behind a missing one move up.

A page label counts from a whole number of 1 or more, as digits, Roman numerals or letters. If a file
has anything else there, viewers such as pdf.js show none of its labels. The functions leave such a
value out and report `document_entry_removed` with `PageLabels.St` for the number or `PageLabels.S`
for the kind. The label then counts from 1, or it shows only its fixed text. If the list has no label at
a place where it names one, for example `null` or a text, the label is empty, and the entry is
`PageLabels.Nums`.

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
them. The result has a list of layers only if the file has one. Without the list, viewers show the
content of every layer, before and after.

### What is not copied

A result has one catalog and one list of pages, both new. Some objects refer to the old ones.
A signature, for example, can name the whole old document. Such a reference then leads to the
new part, or it is empty. Every object that nothing in the result refers to is taken out.

Some programs take out a page but leave it in the file, where no viewer shows it. The
result does not have such a page. Links, bookmarks and named places that lead to it are
reported. If all other pages stay, the tags that describe it stay as well, and so does everything else that
the document still refers to. So a result may still tell something about a page that
another program took out.

Programs can store data of their own in a PDF, for example as `PieceInfo`, as properties of
marked content, or under a name of their own in any object. If all pages stay, this data stays as it is,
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
a `status` for HTTP. There is never a partial result. An error of `append` also has `document`, the position of the file at which
the work ended, counted from 0. It is missing if no single file is the reason.

| `code` | `status` | Reason |
|---|---|---|
| `DAMAGED` | 422 | The file is no PDF, is cut off or contradicts itself |
| `PASSWORD_REQUIRED` | 422 | The file opens only with a password |
| `RESTRICTED` | 422 | The file is protected with an owner password |
| `UNSUPPORTED` | 422 | A program builds the pages when the file opens (dynamic XFA), or the file is packed or protected in an unknown way, for example with a certificate instead of a password. Also, `reorderPages` and `rotatePages` refuse a form that lists a field below another field which does not know it: the field might be lost, and no notice could name it. `extractPages` and `split` also refuse a page whose content is packed in a way that they cannot read, a link into an attached file that went with its page, and [a few forms](#when-you-leave-out-pages) in which nobody can tell what belongs to which page |
| `FORM_NOT_FIRST` | 422 | Only `append`: a file has form fields and is not the first one |
| `SEVERAL_FORMS` | 422 | Only `append`: more than one file has form fields |
| `TOO_LARGE` | 413 | The file, all files of `append` together, all parts of a `split` together or the unpacked data are over a limit, the file repeats a page, a list, a dictionary or a value far more often than a real document does, or its parts overlap |
| `TOO_MANY_PAGES` | 413 | The file, or all files of `append` together, have more pages than `maxPages` |
| `INVALID_INPUT` | 400 | The call names no file, no page, a page that does not exist or an impossible rotation |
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

For `append`, each limit counts for all files together, as if they were one file. The limits for one object, for places of a
page and for levels of form fields count for each file.

| Limit | Value | Change it with |
|---|---|---|
| Size of the file | 100 MiB | `maxBytes` |
| Pages | 5000 | `maxPages` |
| Unpacked structure of the file, without page content, metadata and pictures | 16 MiB and 32 times the size of the file, at most 128 MiB | Fixed. If a part is packed several times, each time counts. |
| Values and names in the structure of the file, and rows of its tables | 1 million, and 4 for each byte of the file | Fixed. Four letters of a long name, text or number count as one value. |
| One object, for example a list | 1 million of these values | Fixed. A text can have 4 million letters. |
| Bytes that the functions read, also when they read a part again | 1 MiB, and 8 times the size of the file with its unpacked structure | Fixed. It stops a file whose parts overlap. |
| Everything that the result gets from the file, before it is packed. For `inspect`, the list of attached files | 32 MiB and twice the size of the file with its unpacked structure | Fixed. It stops a small file whose pages all get the same long label. |
| Unpacked content of pages, pictures and letters that `extractPages` and `split` read | 64 MiB and 64 times the size of the file, at most 512 MiB | Fixed. |
| Values that one call looks at, also when it looks at the same one again | 3 million, 8 for each byte of the file with its unpacked structure, and 20,000 for each result. An object counts as 50 and a dictionary as 20 when they are copied | Fixed. It stops a small file that repeats a list or a long name in many places, also when a `split` would copy a long list into thousands of files. The public test files of pdf.js need less than 10 percent of it, and one of them 16 percent. A large `split` of a file whose fonts have long lists of widths can reach it, see below. |
| Values that one step looks at | 10 million | Fixed. |
| Size of all parts of a `split` | 4 times `maxBytes` | `maxBytes` |
| Names of lost fields, files and layers in all parts of a `split` | 20 million | Fixed. A notice lists at most 1,000 names, so a `split` into single pages stays below it. |
| Places in which a file shows one and the same page | 100 | Fixed. A file that shows it more often is `TOO_LARGE`. Copies of a page count as pages of their own. |
| Levels of form fields below each other | 1000 | Fixed. A deeper file is `DAMAGED`. |

A font can list the width of each letter on its own, as in `[1 [500] 2 [600]]`. Every file of a `split` gets a
copy of the lists that its pages use. A file with thousands of such letters in several fonts can reach the
limit for looked-at values if you split it into very many files. The result is then `TOO_LARGE`. Examples are
1,000 pages with 3 fonts of 2,000 letters each, and 2,000 pages with 3 fonts of 1,200 letters. Fonts that
write the widths of neighboring letters in one list need much less. Split such a file in several calls with
a few hundred parts each.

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
| `split` of 500 pages of text into 500 files | 0.2 s |
| `split` of 500 pages into 500 files, with 20 tags, links, fields, bookmarks or layers for each page | 0.4 s |
| `split` of 500 pages into 500 files, with 20 attached files for each page | 0.7 s |

The first four rows are the highest values from Bun, Chromium and WebKit on one server. A
phone is slower. The whole call takes longer than one step: 4 to 10 seconds for the 120,000 links,
because the time grows with the number of objects in a file. The `split` rows were measured
in Bun while other work kept the server busy. Their whole calls took 2 to 4 seconds for
text, 5 to 16 seconds for the second row and 23 seconds for the attached files.

### Read files from strangers in a process of their own

Someone can build a small file that costs much more time and memory than a normal one. The
functions count the bytes that they read, the parts that they find and each look at them, and they
refuse such a file with `TOO_LARGE`. The limits grow with the size of the file. So a lower `maxBytes`
helps, but it promises no time and no memory. An `AbortSignal` does not help either while
one step blocks the thread. In our tests, files of 1 KB to 4 MB that were built to do harm blocked
their thread for up to 2 seconds. The whole call took up to 5 seconds, and the process used up to
0.8 GB of memory. A larger file can cost more.

A `split` into thousands of files takes longer, because it writes each file on its own. A file of
33 KB with 4,000 empty pages took 10 to 13 seconds to split into 4,000 files. When all these files also shared
a long list or text, the call took up to 20 seconds or ended with `TOO_LARGE`. If you split files from
strangers, a lower `maxPages` helps most.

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

- It does not join forms, and `append` keeps no structure for screen readers of several files.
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
Every function runs on every file, and each page is taken out once on its own. `pdfjs-dist`
reads each result. Text, page size, rotation, fields, attached files, bookmarks, links,
labels and layers must match the input, and every page must draw the same as before. In
Chromium and WebKit the functions must give the same bytes as in Bun.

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
where an action can stand. An action that lost its target must be reported, and what follows it must
still run.

A generator mixes the forms by chance: fonts, pictures, comments, fields with three levels, buttons
with texts, chains of actions, tags, layers and bookmarks, each written in one of the ways that programs
use. The tests take pages out of 400 of these files and put the pages of each file into another order. The files are
always the same ones, and each result is compared as described below. In 400 more files, one value
somewhere in the tags is replaced by any other object of the file.

After every function, another test compares the result with the file object by object. It uses
none of the code that writes the result. Every text and every picture in the result must
belong to a remaining page or to the document as a whole. Everything that belongs to a
remaining page must be there as it was, or a notice must name it. When pages are left out, no trace of the tags may
be there. Further tests put an unknown
entry that leads to another page into every object, and a value of each wrong kind into every
entry that the functions read.

`append` puts every file of the collection in front of and behind a file with something of everything, and beside itself. In these pairs,
both files use the same names for attached files, places, layers, pictures and fonts. What pdf.js finds must be what it
finds in each file, one after the other, and the comparison by object looks at each file on its own.
Another test goes through every kind of list, view and group of layers in every place among the files. pdf.js must show each
page as in its own file, or the call refuses that file.

`bun run test:pdf-collection` adds 46 public files and Poppler as a second reader. It
compares a picture of every page at 96 dpi:

- A page that did not turn must be the same in every pixel.
- A page that turned is drawn anew, and the edges of small letters differ. The mean
  color of each square of 4 mm may differ by up to 20 %. The page turned back must be the
  same in every pixel.

It also puts every file in front of and behind the file with something of everything. Each page of these results
must be the same in every pixel, too.

The script needs `pdfinfo`, `pdftotext`, `pdftoppm` and `pdfdetach`. `--help` lists its
options. You can also pass your own files.
