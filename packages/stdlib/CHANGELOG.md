# Changelog

## 0.45.1

### Patch Changes

- 6a444fb: Scripts with these libraries start in Safari 15.4 and later. Before, one expression that Safari before 16.4 cannot read stopped the whole script, so buttons, menus and dialogs did nothing. Menus, dialogs, calendars and charts also no longer call what these versions lack. In `@k2b/ui`, three parts still need Safari 16.4 until the next change: the text editor, views that render Markdown, and the custom elements of `dist/elements.js`.

## 0.45.0

### Minor Changes

- 937b2d7: `@k2b/stdlib/pdf` can now take pages out of a PDF file and split it. `pdf.extractPages(file, pages)` makes a file with only these pages, and `pdf.split(file, parts)` makes one file for each list of pages. What belongs only to the other pages, such as pictures, fields and attached files, is not in the result, and notices list what the remaining pages lost. The structure for screen readers (tags) is lost when pages are left out, and a notice says so. The original file keeps it.
  
  `reorderPages` and `rotatePages` now also say when a page has a list of pictures and fonts, and the level above it has more of them: viewers such as pdf.js showed these before. A value of the wrong kind, for example a text in the place of a number, is now kept, named in a notice, or the file is refused. The notice `attachments_removed` also has the `count` of the files. If the list of buttons of a field has empty places, the texts for the buttons (`Opt`) lose the same places, so each button keeps its text. If a button has no text there and viewers would show another value for it, a notice says so.

## 0.44.0

### Minor Changes

- 5b2e77c: New entry point `@k2b/stdlib/pdf`: check a PDF file, change the order of its pages and rotate them. Every result lists what it could not keep, such as signatures or bookmarks. It needs the optional package `@cantoo/pdf-lib`.

### Patch Changes

- e0d5e5a: Until now, `reorderPages` and `rotatePages` of `@k2b/stdlib/pdf` could lose things without a notice, although each result promises to list what it could not keep. One page label with a wrong start number, or at a position between two pages, removed the page labels of the whole file. Now the other labels stay, and a value that no label can have is left out and reported.
  
  A field that a form lists below another field which does not know it disappeared. Such a file is now refused with `UNSUPPORTED`.
  
  Pages with layers now also stay visible in every viewer when the file has no list of these layers.

## 0.43.0

### Minor Changes

- e17ff7e: The whole top line of the search window on the Tools website is now the text field, as in the global search. The arrow keys move the marked tool, Enter opens it, and the found words are highlighted. The window shows tools with the words in their name first. On the website and in the Tools application, a search still finds a tool after a small typing mistake, and no longer lists tools that merely contain the typed letters somewhere.
  
  For applications, `@k2b/ui/v2` offers this head as `SearchHead` and marks the results of such a field with `List results`. `fuzzySearch` in `@k2b/stdlib` searches things with a name and a text word by word.

## 0.42.1

### Patch Changes

- 1c5ea41: The install commands in the README name the supported versions. Without them, Bun and npm install SolidJS 2, and Hono 5 for `@k2b/ssr`, which do not work with these packages.
- 9402ad3: The README leads to the k2b monorepo, and its links also work on npm.
- 9402ad3: The package now contains its license text.

## [0.42.0](https://github.com/k2b-dev/cloud/compare/npm-stdlib-v0.41.2...npm-stdlib-v0.42.0) (2026-12-22)


### Features

* **cloud:** keep work in context across apps and preserve Mail and Grids data ([#6500](https://github.com/k2b-dev/cloud/issues/6500)) ([2454358](https://github.com/k2b-dev/cloud/commit/245435829a3e1b2087ce0eee3f2ec10fba763a02))

## [0.41.2](https://github.com/k2b-dev/cloud/compare/npm-stdlib-v0.41.1...npm-stdlib-v0.41.2) (2026-12-13)


### Bug Fixes

* **stdlib:** keep a union-key error assignable to the error contract with large catalogs ([#6450](https://github.com/k2b-dev/cloud/issues/6450)) ([26c9c7d](https://github.com/k2b-dev/cloud/commit/26c9c7dcd383e1cd161a3d405a8e1982eae620ea))

## [0.41.1](https://github.com/k2b-dev/cloud/compare/npm-stdlib-v0.41.0...npm-stdlib-v0.41.1) (2026-12-12)


### Bug Fixes

* **stdlib:** keep type checking fast with large error catalogs ([#6380](https://github.com/k2b-dev/cloud/issues/6380)) ([fe6291f](https://github.com/k2b-dev/cloud/commit/fe6291fc0d13917e3e4262b9cce8cac4160f373c))

## [0.41.0](https://github.com/k2b-dev/cloud/compare/npm-stdlib-v0.40.0...npm-stdlib-v0.41.0) (2026-12-12)


### Features

* **stdlib:** let service errors carry a catalog key and parameters ([#6308](https://github.com/k2b-dev/cloud/issues/6308)) ([14e0533](https://github.com/k2b-dev/cloud/commit/14e05337e056bb7d088bbd82b953c1c0ab72a47e))

## [0.40.0](https://github.com/k2b-dev/cloud/compare/npm-stdlib-v0.39.0...npm-stdlib-v0.40.0) (2026-12-09)


### Features

* **stdlib:** an infinite query can refresh only its first page and keep the later pages ([#6048](https://github.com/k2b-dev/cloud/issues/6048)) ([abb918b](https://github.com/k2b-dev/cloud/commit/abb918b18581a994f2ec61c23d566f835fb5530b))

## [0.39.0](https://github.com/k2b-dev/cloud/compare/npm-stdlib-v0.38.0...npm-stdlib-v0.39.0) (2026-12-05)


### Features

* **stdlib:** isComposingKey keeps Enter from submitting during an input method's composition ([#5536](https://github.com/k2b-dev/cloud/issues/5536)) ([f5a9981](https://github.com/k2b-dev/cloud/commit/f5a99812bd6339b90f76f127bd76741bfcf30f40))

## [0.38.0](https://github.com/k2b-dev/cloud/compare/npm-stdlib-v0.37.0...npm-stdlib-v0.38.0) (2026-12-04)


### Features

* **stdlib:** a failed call can be repeated exactly, and a bound button's Retry does ([#5201](https://github.com/k2b-dev/cloud/issues/5201)) ([a2bb44a](https://github.com/k2b-dev/cloud/commit/a2bb44a383f5deb3225b29021c14026a28a2c15a))
* **stdlib:** a mutation can end with its component, and mutation.keyed gives each row its own ([#5260](https://github.com/k2b-dev/cloud/issues/5260)) ([f8a18d0](https://github.com/k2b-dev/cloud/commit/f8a18d0c88d6c69e41bb8b427c4cee260c5523c0))


### Bug Fixes

* **stdlib:** a mutation running when the page comes back from the back/forward cache ends as aborted ([#5134](https://github.com/k2b-dev/cloud/issues/5134)) ([324cabf](https://github.com/k2b-dev/cloud/commit/324cabfae83aa8f339feef71437d64c8f04c35b6))
* **stdlib:** a query load running when the page comes back from the back/forward cache starts again ([#5144](https://github.com/k2b-dev/cloud/issues/5144)) ([aefcbb2](https://github.com/k2b-dev/cloud/commit/aefcbb2dee678b538730db1682727e9c9cf88668))
* **stdlib:** a refresh whose abort handler ends the query starts no further load ([#5153](https://github.com/k2b-dev/cloud/issues/5153)) ([d3b5761](https://github.com/k2b-dev/cloud/commit/d3b57619b7c867f3da574ad8b7c9e8c8ed7d3e9d))

## [0.37.0](https://github.com/k2b-dev/cloud/compare/npm-stdlib-v0.36.1...npm-stdlib-v0.37.0) (2026-12-02)


### ⚠ BREAKING CHANGES

* **code:** Code pages are HTML returned with the SDK's `html` tag and shown in a sandboxed frame. `c.page`, the TSX page blocks, `jsx` and the JSON page tree are removed. A Code version that still uses them fails `cld code check`, and its active pages answer 503 until the Code is rebuilt with `html` and resubmitted. Page scripts run only on routes with `{ scripts: true }` and the `page_scripts` policy row. Operations: see *Code pages are HTML* in upgrade-to-code.

### Features

* **code:** Code pages are plain HTML from the Code's own routes, in a sandboxed frame, with approved scripts and streamed downloads ([#4793](https://github.com/k2b-dev/cloud/issues/4793)) ([399a534](https://github.com/k2b-dev/cloud/commit/399a534e7434e4da3d145c09f9e856ab70678fb3))
* **stdlib:** a short relative date and time for a quiet line ([#4717](https://github.com/k2b-dev/cloud/issues/4717)) ([df28793](https://github.com/k2b-dev/cloud/commit/df287938c3a22d25ee74352824f4f70ac9ddc48a))
* **stdlib:** DATEV master data for customers, suppliers and account labels ([#4832](https://github.com/k2b-dev/cloud/issues/4832)) ([04d262d](https://github.com/k2b-dev/cloud/commit/04d262d9d56fc396a63b05b0409429fe7128520f)), closes [#4824](https://github.com/k2b-dev/cloud/issues/4824)
* **stdlib:** exact decimal arithmetic for money and quantities ([#4835](https://github.com/k2b-dev/cloud/issues/4835)) ([3341b24](https://github.com/k2b-dev/cloud/commit/3341b24c7b969ae8d2d08cc9fe3d5b9142ad6149))
* **stdlib:** optimistic.create() shows a change at once, reconciles it with the server, and rolls back visibly; Spaces completes tasks with it ([#4817](https://github.com/k2b-dev/cloud/issues/4817)) ([62652c5](https://github.com/k2b-dev/cloud/commit/62652c58713f178469f4245df4900194440f333e))


### Bug Fixes

* **stdlib:** a query created inside a computation no longer rebuilds on every source change ([#5084](https://github.com/k2b-dev/cloud/issues/5084)) ([5e015c3](https://github.com/k2b-dev/cloud/commit/5e015c3fa11a5fd25ba2de1e3b2b88ca9c7c2bf3))
* **stdlib:** an infinite query page that repeats its cursor fails instead of loading forever ([#5081](https://github.com/k2b-dev/cloud/issues/5081)) ([bc45205](https://github.com/k2b-dev/cloud/commit/bc45205a22339d6410cbdad5042da43a1943fdd1))
* **stdlib:** an infinite query retry starts one request when a list reacts to the cleared error ([#5082](https://github.com/k2b-dev/cloud/issues/5082)) ([878c678](https://github.com/k2b-dev/cloud/commit/878c678171c408d8a42ef7f9a08e4bcc68515a85))
* **stdlib:** an infinite query with zero initial pages loads its first page ([#5083](https://github.com/k2b-dev/cloud/issues/5083)) ([ef459b8](https://github.com/k2b-dev/cloud/commit/ef459b82e9362f158ad31943b64fcd60e0f6e559))
* **stdlib:** unit runs never download the DATEV fixtures; the stdlib job runs them required ([#4686](https://github.com/k2b-dev/cloud/issues/4686)) ([d34e6ee](https://github.com/k2b-dev/cloud/commit/d34e6ee6426c0396c304fcafb85655546c0e6e05))

## [0.36.1](https://github.com/k2b-dev/cloud/compare/npm-stdlib-v0.36.0...npm-stdlib-v0.36.1) (2026-11-23)


### Bug Fixes

* **stdlib:** optional peers solid-js and lean-qr name the versions stdlib supports ([#4048](https://github.com/k2b-dev/cloud/issues/4048)) ([f7efa78](https://github.com/k2b-dev/cloud/commit/f7efa7817631ed6e3d74c1dbcb53546eecfeaab3))

## [0.36.0] — 2026-11-19

- Add optional `DatevPosting.documentGuid`: EXTF 700/13 column 20 (Beleglink)
  links to a Belegtransfer document as `BEDI "<GUID>"`, with doubled inner quotes
  in CSV. Omission preserves the existing empty column and all other bytes.
  GUIDs use 36 hexadecimal characters/hyphens (8-4-4-4-12), without braces;
  uppercase/lowercase is accepted and preserved, matching DATEV's document XSD.
- Add `datevXml` kind `documentImage` with required `guid` and nonempty `files`.
  It writes only File extensions in `document.xml` and the attached files,
  without ledger extensions or generated ledger XML. `createDatevXmlPackage`
  checks these packages against the same pinned official XSDs. Existing ledger
  documents and their ZIP bytes are unchanged.
- **Type migration:** `DatevXmlDocument` includes `documentImage`;
  `DatevXmlFileDocument` includes file-only metadata without `dataFile`, `xml`
  or `amount`. Check `document.dataFile !== undefined` before using ledger
  metadata. File-only documents contribute zero to `lineCount`.
- DATEV import remains unverified: the expected filing under "Sonstige Belege"
  must be confirmed with the accounting firm, including that images produce no
  additional inbox booking proposal. Release verification note:
  Ein Testimport in DATEV ist hier nicht möglich; die Kanzlei muss einmal Testimport plus Beleglink prüfen.

## [0.35.0] — 2026-11-19

- Expand `ServiceError.status` to the HTTP error statuses used by consumers,
  including 413, 422, 429, 502, 503 and 504. Custom domain codes such as
  `READ_UNAVAILABLE` now work with `fail()` and status 503 without casts (#31).
- Add `err.unavailable(why?)` for `UNAVAILABLE`/503 (default message:
  "Service unavailable") and `err.tooManyRequests(why?)` for
  `TOO_MANY_REQUESTS`/429 ("Too many requests").
- Preserve the existing numeric shape check in `isServiceError()` and
  error pass-through in `tryCatch()`, including consumer-defined statuses
  outside the static type, such as 499. This release adds no runtime status
  restriction. Consumers with exhaustive status/code mappings may need to
  handle the new union members.

## [0.34.1] — 2026-11-18

- Date displays reuse a bounded set of Intl formatters by locale, timezone and
  format. `formatDateTime()` formats its existing 24-hour clock directly from
  the instant, avoiding a Dayjs timezone conversion and localized-string parse
  for every row. The date retains its locale and calendar; the clock reads
  the requested timezone directly, including at DST boundaries, without a
  host-local parsing roundtrip. Calendar arithmetic is unchanged.

## [0.34.0] — 2026-11-16

- Solid `mutation.create()` exposes `status()` (`idle`, `pending` while `onBefore`
  runs, `loading`, `success`, `error`, `aborted`) and `settledAt()`, the time of the
  last end. `settledAt()` is strictly increasing, so it changes on every end, also
  for two equal errors in a row; the new `now` option sets the clock. Several
  buttons, menu items, or hotkeys bound to one mutation can show the same state.
- **Behaviour change:** a `mutate()`, `retry()`, or `run.retry()` while another call
  is `pending` or `loading` is dropped by default (`concurrency: "drop"`): it runs
  nothing, changes no state, runs no hook, and resolves `"dropped"`. This also guards
  hotkeys, form submits, and code. **Migration:** give mutations where the newest call
  must win (autosave, search as you type, drag reorder, rapid toggles) `concurrency:
  "replace"`, which keeps the old superseding behaviour; give rows their own mutation;
  release local busy flags after the `await`, not only in `onFinally`.
- **Behaviour change:** `mutate()`, `retry()`, and `run.retry()` resolve with the
  call's outcome, `"success" | "error" | "aborted" | "dropped" | "superseded"`
  (`MutationOutcome`), instead of `undefined`. `dropped`: the call ran nothing;
  `superseded`: it ran but a newer call replaced it (`concurrency: "replace"`).
  **Migration:** after `await`, branch on the outcome instead of reading `error()` or
  `data()`, which may describe another call.
- **Behaviour change:** `abort()` ends the call in flight at once: `status()` becomes
  `aborted` synchronously and `onAbort`/`onFinally` run right away, also while the
  mutation function still runs (formerly they ran only when it returned); whatever
  the function returns later is discarded. A call still in `onBefore` ends the same
  way, its later `onBefore` result is ignored, and the hook's new `signal` fires.
  `abort(); mutate(next)` starts `next` at once.
  Abort hooks and signal listeners may start a new run without losing its state.
  Hook or reader errors during abort reject `mutate()`, and `onFinally` runs once.
- `retry()` resolves `"dropped"` when the last call never reached the mutation
  function (cancelled, aborted while pending, failed in `onBefore`); it never repeats
  an older call.
- `onBefore(vars, { cancel, signal })`: `signal` fires when `abort()` ends the call while
  the hook runs; check it after every `await`. `cancel()` ends the hook immediately; the call ends
  `aborted` without `onError` or `onAbort`, `onFinally` runs without a context,
  `mutate()` resolves `"aborted"`, and `retry()` does not repeat it. Ask first, then
  change optimistically.
- `onError(error, ctx, run)`: `run.retry()` repeats exactly the failed call, also
  after other calls ran. A call that failed in `onBefore` runs `onBefore` again.
  Wrappers that forward `onError` must pass the third argument.
- `loading()`, `error()`, and `status()` are now committed before `onError` and
  `onAbort` run, as they already were before `onSuccess`, so hooks may start the
  next call. A throw in `onSuccess` keeps `status()` at `success` and still
  rejects `mutate()`.
- With `concurrency: "replace"`, a newer call that fails or is cancelled in
  `onBefore` while an older run loads no longer writes an end in the middle of that
  run, and a success clears `error()`.

## [0.33.0] — 2026-11-16

- `err.conflict(message)` takes its full sentence as given and appends nothing.
  It used to append " already exists", which turned sentences such as
  "Task changed; read it and retry" into "Task changed; read it and retry
  already exists" (k2b-dev/cloud#1326).
- Migration: a call that passes only a noun keeps its meaning with the words
  written out, for example `err.conflict("Email")` becomes
  `err.conflict("Email already exists")`. Calls that already pass a sentence
  need no change. This message change requires a minor release under the 0.x
  convention.

## [0.32.2] — 2026-11-14

- Highlight presets keep their output while bounding delimiter scans: unfinished
  block comments in the code and SQL presets run through EOF, failed quoted-token
  scans are cached through EOF, and failed SQL bracket-identifier and shell
  `${...}` scans through the newline or EOF, so repeated openers never rescan the
  same suffix. Token class names are trimmed in linear time (#24).
- This restores the 0.32.0 output for unfinished quoted strings, SQL bracket
  identifiers and shell `${...}` variables; only unfinished block comments still
  highlight through EOF.

## [0.32.1] — 2026-11-14

- Highlight presets consume unfinished block comments and quoted strings through
  EOF instead of rescanning the rest of the input at each repeated opener; SQL
  bracket identifiers and shell `${...}` variables stop at a newline or EOF. Closed
  tokens keep their output. A 75,000-character input went from 2.3 s to under
  1 ms (#23).
- Output change: an unfinished quoted string is highlighted as a string through
  EOF, where 0.32.0 left the rest of the input plain.

## [0.32.0] — 2026-11-09

- Accept omitted or empty seller/buyer address line 1 (BT-35/BT-50), omit empty
  CII `LineOne`, and accept its absence in strict XML/PDF readers (#21).
- Type migration: `Invoice` and strict parsed output now expose `line1` as
  `string | undefined`. Check presence or use `line1 ?? ""` for display.
  This reader type widening requires a minor release under the 0.x convention.
- Keep country, city, postcode and supplied-text checks unchanged. Existing
  nonempty address lines produce byte-identical XML. Add Schematron 1.3.16,
  XSD, XML/PDF round-trip and legacy-byte regression coverage.

## [0.31.1] — 2026-11-08

- Let applications theme pointer drag previews through `--stdlib-dnd-ghost-shadow`,
  `--stdlib-dnd-badge-shadow`, and `--stdlib-dnd-badge-bg` without `!important` (#19).
  Existing shadows and badge background remain the defaults.

## [0.31.0] — 2026-10-22

- Add explicit BT-114 payment rounding through
  `einvoice.calculate(lines, { roundingAmount })`, `InvoiceCalculationOptions`,
  and `InvoiceTotals.roundingAmount` (#14). Validation, CII XML generation and
  strict parsing preserve the signed amount, including explicit zero.
- VAT and gross totals retain their net-based calculation; the amount due is
  gross plus rounding. For example, net 84.03 + VAT 15.97 = gross 100.00,
  with rounding -0.01 and amount due 99.99. Callers choose the adjustment;
  `money.taxFromGross` is unchanged. Omitting rounding preserves existing
  result shapes and XML bytes.
- Reject malformed rounding, negative amounts due, inconsistent declared
  totals and generated totals beyond the existing supported range.

## [0.30.0] — 2026-10-18

- Add DATEV XML-Schnittstelle online 6.0 packages for DATEV Belegtransfer:
  `datevXml.validate` and `datevXml.serialize` in `@k2b/stdlib/finance` build a
  ZIP with `document.xml`, one ledger file per document and the document images
  for incoming invoices (`accountsPayableLedger`), outgoing invoices
  (`accountsReceivableLedger`) and cash (`cashLedger`, Kassenbuch online).
  Serialization is synchronous, deterministic and needs no XSD engine.
- Add `createDatevXmlPackage(input, { schemas })` and
  `validateDatevXml(xml, { schema, schemas })` in `@k2b/stdlib/finance/validate`.
  `createDatevXmlPackage` checks `document.xml` and every ledger file against
  DATEV's XSDs (version 6.0) and returns bytes only when all pass. The XSDs are
  not shipped: callers supply them, `datevXmlSchemaSha256` pins each file and a
  missing or changed file returns `INTERNAL` (`validator_unavailable` /
  `schema_integrity`). `loadDatevXmlSchemas(dir)` in `@k2b/stdlib/bun` reads them.
- `validateInvoiceXml` returns `validator_unavailable` instead of rejecting when
  its reader cannot be loaded (for example without `saxes`).
- The publish workflow fails unless the tag equals the `package.json` version and
  the tagged commit is on `main`; it no longer rewrites the version from the tag.
- Invalid values fail with field paths and are never cut, replaced or converted:
  DATEV character set and NFC, field lengths (booking text 30), `0.00` amounts,
  mixed signs within an invoice, creditor and debtor account ranges, dates
  outside the period, duplicate GUIDs, file names, types and sizes (20 MB per
  file), and DATEV's package limits (4999 documents, 5000 lines, 465 MB).

## [0.29.0] — 2026-10-12

- Add German public holidays by federal state: `publicHolidays(year, region)`
  returns the statutory holidays of `"DE"` or `"DE-<state>"` as dates with stable
  keys (no translated names), including Easter-based dates and the years in which
  state holidays were introduced. Out-of-range years throw a `RangeError` (#8).
- Declare `"sideEffects": false`, so bundlers keep only the root exports you
  import. Importing `i18n` alone no longer pulls in dayjs and big.js (about 41 KB
  minified down to about 1.5 KB). If you use dayjs directly, register its `utc`
  and `timezone` plugins yourself (#9).

## [0.28.0] — 2026-10-08

- Keep errors thrown by components and computations that read Solid primitive
  signals out of the primitive's own state. `query.create`, `query.createInfinite`,
  `mutation.create`, `clipboard.create`, and `clipboard.createWriter` no longer
  store these errors in `error()`; they reach the nearest Solid error boundary or
  surface as unhandled errors.
- Commit query results in one batch after internal state settles. Loading flags
  stay consistent and `invalidate()` resolves when its snapshot was committed,
  even if a reader throws. A reader error while a load, `invalidate()`,
  `loadMore()`, or `abort()` starts no longer leaves a query looking busy without
  a running load.
- **Behavior change:** `mutate()` and `retry()` reject with errors thrown by
  `onSuccess` or by readers of the committed result. These errors no longer set
  `error()` or call `onError`. `onSuccess` runs after `data()` and `loading()`
  are updated. Handle `onSuccess` failures with `try/catch` around `mutate()` or
  an error boundary instead of `onError`.
- Clipboard `copy()` rejects with reader errors during copy feedback instead of
  reporting a failed copy, and `wasCopied()` always resets.

## [0.27.0] — 2026-09-29

- Make E-Invoice payment instructions optional. Support cash (10), credit
  transfer (30/58), online payment services (68), and clearing (97), with optional
  payment information. Existing payment objects default to 58 with unchanged XML.
- Add header invoicing periods and allow invoice/selfBilling references for
  additional charges. Add `selfBillingCreditNote` (261) for buyer-issued reductions;
  update exhaustive kind switches. Credit notes can omit payment instructions. Validate
  payment accounts, period dates, reference numbers/dates and K delivery data.
- **Type migration:** `Invoice.payment` and `serviceDate` are optional, including
  default XML/PDF parse results. Guard presence before access. Bank fields are
  optional in the type and checked by payment code; readers return explicit codes.
- **Output change:** Absolute dates use Intl locale order and punctuation for
  every locale. Default English becomes `Mar 5, 2025`; German becomes
  `5. März 2025`. This also affects `formatDateTime`, relative absolute fallbacks
  and recurrence until dates. UTC defaults and the 24-hour clock are unchanged.
- Add `formatDate(input, { style: "numeric" })` for padded numeric dates in locale
  order. `formatDateKey`, `formatDateShort`, and relative bucket logic stay unchanged.
- Add payment, period, and correction round trips, legacy XML byte regression,
  XSD checks, official CII Schematron cases, and migration examples.

## [0.26.0] — 2026-09-23

- Generate and read CII EN16931 invoices with VAT categories S, Z, E, AE, K, G,
  and O. Omitted categories still mean S; existing S XML output is unchanged.
- Group tax by category and numeric rate. Accept exemption text (BT-120) and
  VATEX codes (BT-121) on lines or declared groups, and return group reasons on
  parsed lines. Support mixed S+E invoices and E margin schemes with VATEX-EU-F,
  VATEX-EU-I, and VATEX-EU-J.
- Check category rates, zero disclosed tax, reasons, identities, group
  membership, and O exclusivity. Z forbids exemption reasons. O omits XML rates
  and VAT IDs while retaining `taxRate: "0"` and `vatId: ""` in the string API.
- Add optional party `id`, seller `taxRegistrationId`, and invoice
  `deliverToCountryCode` for the relevant identity and delivery requirements.
  AE/K require the buyer VAT ID; K also requires the actual delivery country.
- Add an example for §25a, category round trips, XSD checks, and official EN16931 CII
  Schematron regression cases. Runtime XML validation remains XSD-only.
- Add backward-compatible `mode: "incoming"` XML/PDF overloads with a separate
  `IncomingInvoice` model for independent EN16931 and CII XRechnung 3.0/2.3
  invoices. Preserve optional data, payment variants, currencies, price bases,
  periods, adjustments, declared totals, and explicitly unmapped XML fields.
- Run 11 unchanged, hash-pinned public invoices through extraction assertions,
  XSD and official EN16931 core Schematron in CI. Add malformed-input and
  ambiguity regressions; existing strict reader/generation APIs stay intact.
- Keep the compiled invoice XSD available after another libxml2 consumer resets
  global input providers; repeated and concurrent validation stays independent.
