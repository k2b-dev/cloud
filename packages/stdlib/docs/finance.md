# DATEV and SEPA serialization

`@k2b/stdlib/finance` validates typed inputs, generates DATEV booking and master
data CSV or SEPA credit-transfer XML, and reads DATEV master data exports.
It does not query data, map fields, store files, submit
payments, or track payment status. Generating a file is not a payment.

For exact quantities and formula arithmetic, use [decimal](./decimal.md) and
[money](./money.md) from `@k2b/stdlib`. These root exports do not require the
optional finance-format peers below.

```sh
bun add @k2b/stdlib zod@^4.4.3 ibantools@^4.5.4 saxes@^6.0.0
# Optional, only for full XSD validation:
bun add libxml2-wasm@0.6.0
```

The finance subpath requires Zod, ibantools and saxes as optional peers. The root,
`/browser`, `/solid`, `/qr`, and `/bun` entry points do not import finance formats.
Both serializers and input validators run in pure JavaScript. They do not import
the XSD or WASM engine. Full XSD checking is an explicit, separate step through
`@k2b/stdlib/finance/validate`; only that subpath needs the WASM peer.

For reading bank account reports, see [camt.052 import](./camt.md). For DATEV
Belegtransfer packages with document images, see [DATEV XML](./datev-xml.md).

## Public contract

```ts
import { datev, sepa } from "@k2b/stdlib/finance";
import type {
  DatevHeader, DatevBatch, DatevPosting, DatevFile,
  SepaHeader, SepaBatch, SepaTransfer, SepaFile,
  FinanceResult, FinanceError, FinanceIssue,
} from "@k2b/stdlib/finance";

// Configuration checks need no rows, timestamps, or generated IDs.
datev.validateHeader(input: unknown): FinanceResult<DatevHeader>;
sepa.validateHeader(input: unknown): FinanceResult<SepaHeader>;

// Input validation also accepts untrusted JSON. It performs no coercion.
datev.validate(input: unknown): FinanceResult<DatevBatch>;
sepa.validate(input: unknown): FinanceResult<SepaBatch>;

// Both serializers revalidate inputs. Failed results contain no partial file.
datev.serialize(input: DatevBatch): FinanceResult<DatevFile>;
sepa.serialize(input: SepaBatch): FinanceResult<SepaFile>;

// Checks arbitrary XML against the pinned XSD, not all semantic batch rules.
import { validateSepaXml, sepaSchemaSha256 } from "@k2b/stdlib/finance/validate";
validateSepaXml(xml: string): Promise<FinanceResult<void>>;
sepaSchemaSha256: string;
```

The signatures above are reference notation. `validate` returns a validated copy;
`serialize` returns bytes and exact string totals. Inputs are not mutated. No
accounts, tax codes, IBANs, IDs, or current dates are generated.

`FinanceResult<T>` uses stdlib's `{ ok: true, data: T }` or
`{ ok: false, error: FinanceError }`. An error has `code` (`BAD_INPUT` or
`INTERNAL`), `status`, `message`, and an `issues` array:

```ts
const result = sepa.validate(untrustedJson);
if (!result.ok) {
  for (const issue of result.error.issues) {
    console.log(issue.code, issue.path, issue.message);
    // e.g. "invalid_input", ["rows", 1, "amount"], "..."
  }
}
```

Input paths contain field names and zero-based row indices. XML errors use
`["xml"]` with one-based `line` and `column` when available. Issue codes are
`unsupported_format`, `input_limit`, `invalid_input`, `invalid_xml`,
`schema_mismatch`, `schema_integrity`, and
`validator_unavailable`. Missing validator support or schema-integrity failures
are `INTERNAL`; invalid caller data is `BAD_INPUT`. Diagnostic messages are not
stable localization keys; use codes and paths for application UI.

Booking and SEPA batches require a supported literal `format`, `currency: "EUR"`, and
`createdAt` as a UTC timestamp with exactly three fractional digits, for example
`"2026-09-11T12:34:56.789Z"`. The caller supplies and persists the timestamp and
payment IDs. SEPA dates and timestamps reject year zero (as required by XSD).
Identical inputs produce identical bytes in input row order.

Amounts are positive canonical decimal **strings with exactly two fraction
digits**. `"12.30"` is accepted; `12.3`, `"12.3"`, `"12.300"`, `"01.00"`,
`"1e2"`, `"-1.00"`, and `"0.00"` are rejected. Totals use exact decimal addition
and remain strings, even when their minor-unit value exceeds a safe JS integer.
There is no rounding, currency conversion, or number-to-decimal coercion.

## Generate a DATEV booking batch

```ts
import { datev } from "@k2b/stdlib/finance";

const result = datev.serialize({
  format: "datev-700-13",
  currency: "EUR",
  createdAt: "2026-09-11T12:34:56.789Z",
  applicationInformation: "InvoiceTool", // optional; empty when omitted
  consultantNumber: "29098",
  clientNumber: "55003",
  fiscalYearStart: "2026-01-01",
  accountLength: 4,
  periodStart: "2026-09-01",
  periodEnd: "2026-09-30",
  label: "September 2026",
  finalize: false,
  rows: [
    {
      amount: "123.45", direction: "S", account: "00440", counterAccount: "70000",
      documentDate: "2026-09-11", documentNumber: "RE-2026-1",
      text: 'Office; "rent"', taxKey: "0009",
    },
    {
      amount: "3.00", direction: "H", account: "00440", counterAccount: "70000",
      documentDate: "2026-09-12", documentNumber: "GS-2026-1", text: "Credit",
    },
  ],
});
if (!result.ok) throw new Error(JSON.stringify(result.error));
result.data.bytes;       // Uint8Array; save using an EXTF_*.csv filename
result.data.rowCount;    // 2
result.data.debitTotal;  // "123.45"
result.data.creditTotal; // "3.00"
```

The supported subset is DATEV 700/13, EUR booking batches: UTF-8 with BOM,
semicolon-separated fields, 31 header fields, 125 data columns, CRLF line endings,
and doubled quotes in quoted values. Leading zeros in accounts and tax keys are
preserved. Unused columns remain empty.

Supported fields and limits inherited from the Grids implementation:

| Field | Supported values |
|---|---|
| `consultantNumber` | 4–7 digits, no leading zero, at least 1001 |
| `clientNumber` | 1–5 digits, no leading zero |
| `accountLength` | Integer from 4 through 8 |
| Fiscal, period, and document dates | Real ISO dates in 2000–2099; period within one fiscal year; document within period |
| `label` | 1–30 characters; Unicode letters/numbers, `_`, `.`, `-`, `/`, spaces |
| `finalize` | Required boolean; controls DATEV import finalization |
| `chartOfAccounts` | Optional header field 27; two or four digits such as `"04"`, preserving leading zeros |
| `amount` | `0.01` through `9999999999.99` |
| `direction` | `S` or `H`; credits use the appropriate side, not a negative amount |
| `account`, `counterAccount` | 1–9 digits, not all zero; at most `accountLength + 1` digits |
| `documentNumber` | 1–36 ASCII letters/digits or `_$&%*+-/` |
| `documentGuid` | Optional Belegtransfer document GUID (since 0.36.0); 36 characters, hex 8-4-4-4-12, no braces; case preserved |
| `text` | Optional, at most 60 characters |
| `taxKey` | Optional, exactly four digits |
| `costCenter1`, `costCenter2` | Optional, up to 36 Unicode letters/numbers, underscores, spaces |

The extracted API additionally accepts optional `applicationInformation`, up to
16 characters, in header field 31. Text fields reject controls and unpaired
surrogates. `createdAt` must also be in 2000–2099. Empty batches and unsupported
fields fail. No accounting balance or tax-code meaning is inferred or checked.

### Link a posting to its document image

Since 0.36.0, set `documentGuid` on each row that should open a transferred
image. Pass only the GUID, for example `"E0A08953-FBAA-4054-AF36-993D5D68F040"`,
using exactly the same spelling as `document.guid` in the Belegtransfer package.
Omit it to leave column 20 empty; an empty string, braces, a compact GUID or a
preformatted `BEDI` link fails validation at `["rows", index, "documentGuid"]`.
Both upper- and lowercase hex are accepted without conversion.

The cell value is `BEDI "E0A08953-FBAA-4054-AF36-993D5D68F040"`. Its exact CSV
representation, including the outer quotes and doubled inner quotes, is:

```csv
"BEDI ""E0A08953-FBAA-4054-AF36-993D5D68F040"""
```

Source (checked 2026-11-19): [DATEV format description, Booking batch, field 20](https://developer.datev.de/de/file-formats/details/datev-format/format-description/booking-batch).
DATEV explicitly specifies `BEDI`, one separating space, quoted GUID and doubled
quotes. This cell format is documented, not an assumption. GUID shape and both
hex cases follow `p10037` in DATEV's [Document_types_v060.xsd archive](https://developer.datev.de/assets/XSD_3c866dbe96.zip).
The CSV description does not explicitly guarantee case-insensitive lookup; the
library preserves the supplied case, so reuse the same GUID in both files.

See [image-only Belegtransfer](./datev-xml.md#transfer-images-and-link-monthly-bookings)
and the [combined example](../examples/datev-beleglink.ts). Applications own
GUID generation, persistence, matching documents to rows and import order.

**Release verification note:** Ein Testimport in DATEV ist hier nicht möglich; die Kanzlei muss einmal Testimport plus Beleglink prüfen.

## Write and read DATEV master data

Use `datev.masterData` for **Debitoren/Kreditoren**, category 16, version 5
(254 columns), and `datev.accountLabels` for **Kontenbeschriftungen**, category
20, version 3 (4 columns). Both expose `validateHeader(unknown)`,
`validate(unknown)`, `serialize({ header, rows })` and `parse(bytes)`.
Validation and serialization return `FinanceResult`; serialization revalidates
and returns `{ bytes, rowCount }`. Output uses UTF-8 BOM, CRLF and quoted text,
with doubled inner quotes. The date-range and booking-only header fields stay
empty. These namespaces select the category and version; pass no `format`,
`currency`, period or finalization setting.

```ts
import { datev } from "@k2b/stdlib/finance";
import type { DatevMasterDataHeader } from "@k2b/stdlib/finance";

const header: DatevMasterDataHeader = {
  consultantNumber: "29098", clientNumber: "55003",
  fiscalYearStart: "2026-01-01", accountLength: 4,
  createdAt: "2026-11-29T12:34:56.789Z", // required caller timestamp for writing
  chartOfAccounts: "04", // optional; header field 27
};
const batch = datev.masterData.validate({
  header,
  rows: [
    { account: "10001", accountType: "debtor", recipientType: "2",
      companyName: "Example GmbH", shortName: "Example",
      street: "Beispielstraße 1", postalCode: "01234", city: "Dresden", country: "DE",
      euCountry: "DE", vatId: "123456789", email: "info@example.com",
      iban: "DE89370400440532013000", customerNumber: "K-1", diverseAccount: false },
    { account: "70001", accountType: "creditor", recipientType: "1",
      lastName: "Example", firstName: "Anna" },
  ],
});
if (!batch.ok) throw new Error(JSON.stringify(batch.error));
const file = datev.masterData.serialize(batch.data);
if (!file.ok) throw new Error(JSON.stringify(file.error));

const parsed = datev.masterData.parse(file.data.bytes);
// parse returns this object directly, not FinanceResult.
parsed.header;   // DatevParsedHeader | null
parsed.rows;     // valid DatevMasterDataRow[] only, in source order
parsed.encoding; // "utf-8" | "windows-1252"
for (const issue of parsed.issues) {
  console.log(issue.line, issue.field, issue.path, issue.message);
}

const labels = datev.accountLabels.serialize({
  header,
  rows: [{ account: "4400", label: "Office supplies", languageId: "de-DE",
    longLabel: "Office supplies and equipment" }],
});
```

`DatevMasterDataHeader` is the shared write header for master data and account
labels; `DatevParsedHeader` is their shared read header. Headers share the booking
header's consultant/client, fiscal-year, `accountLength`, optional
`applicationInformation` and `chartOfAccounts` rules.
Writing requires a caller-supplied `createdAt` in the same UTC timestamp syntax
as bookings. Reading also accepts an absent timestamp. No clock is read.
Optional `label` accepts 0–30 characters; writing uses the booking label's
character rule, while reading preserves punctuation such as `Export (2024)`.
Both writers reject empty batches, unknown fields, controls and unpaired
surrogates.
DATEV header timestamps carry no time zone: the reader preserves their digits
in the UTC-shaped `createdAt` string without recovering the exporter's zone.
A read `createdAt` is therefore not reliably UTC; do not treat it as an instant
without confirming the exporter's time zone.

The supported master-data fields are:

| API field | DATEV column | Limit or values |
| --- | --- | --- |
| `account`, `accountType` | 1 | Exactly `accountLength + 1` digits; `debtor` starts with 1–6, `creditor` with 7–9 |
| `companyName` | 2 | 50 characters, recipient type `"2"` |
| `lastName`, `firstName` | 4, 5 | 30 characters each, recipient type `"1"` |
| `unspecifiedName` | 6 | 50 characters, recipient type `"0"` |
| `recipientType` | 7 | `"0"` unspecified, `"1"` person, `"2"` company; omitted uses DATEV's company default |
| `shortName` | 8 | 15 characters |
| `euCountry`, `vatId` | 9, 10 | Write both or neither: two uppercase country letters (including EL/XI); VAT ID without country prefix, up to 13 characters |
| `street`, `postalCode`, `city`, `country` | 16, 18, 19, 20 | 36 characters, up to 10 characters (including international postal codes), 30 characters, two uppercase country letters |
| `email`, `iban` | 33, 45 | 60 and 34 characters; syntax/checksum and ownership are not checked |
| `customerNumber`, `taxNumber` | 99, 100 | 15 and 20 characters |
| `diverseAccount` | 105 | Optional boolean, written as unquoted 0/1 |

Only `account` and `accountType` are required on a master-data row. Names are
optional for partial updates. On write, supplied nonempty names must match the
recipient type. Reading preserves mismatching names already stored by DATEV;
resolve them before re-exporting. Account type is inferred from the first digit
when parsing.
The writer does not enforce name or country requirements per recipient type or
country; callers must check those requirements.
Reading preserves incomplete `euCountry`/`vatId` pairs; supply the missing part
or remove both before writing.
Accepting international postal codes deliberately deviates from DATEV field 18's
digits-only expression in the [Debitoren/Kreditoren table](https://developer.datev.de/de/file-formats/details/datev-format/format-description/debitorskreditors).
Verify these postal codes on the first real import into DATEV Rechnungswesen.
Empty optional cells are omitted from parsed rows. Other columns are ignored
on read and left empty on write: parsing returns the supported field projection,
not a lossless representation of all 254 fields. Applications must preserve
the original bytes when they need unsupported bank, payment or reminder fields.

Account labels require `account`, `label` (up to 40 characters), and
`languageId: "de-DE"`; `longLabel` is optional (up to 300 characters).
Accounts preserve leading zeros and accept 1 through `accountLength + 1`
digits, excluding all-zero accounts.
Reading additionally accepts `en-GB` and `en-EN`: DATEV's description uses the
former while its expression uses the latter. Parsed label rows have type
`DatevParsedAccountLabel`; validate them before re-exporting with the German-only writer.
Other language IDs are unsupported.

Readers recognize UTF-8 **with BOM**; BOM-less input uses Windows-1252, which
also handles the shared ISO-8859-1 repertoire. These two legacy encodings cannot
be reliably distinguished. BOM-less bytes that form valid multi-byte UTF-8 are
ambiguous: the reader returns a line-1 `encoding` issue, a null header and no
rows, rather than returning potentially corrupted text. Confirm the source
encoding and convert to UTF-8 with BOM to recover. ASCII-only legacy files remain valid.
UTF-16/32 input is unsupported. Readers accept EXTF and DATEV's DTVF marker,
check header 700, category, name, format version, account length and dates, and
require the declared column count. DATEV's official sample and prose table use
different heading spellings. Supported columns must be in their declared
positions with either official spelling; reordered columns fail. Unmapped
column labels are not compared.

An invalid header or heading shape returns `header: null`, no rows, and issues.
Populated header fields 15/16 (`Datum von/bis`) are ignored with one line-1
issue; the valid header and all valid rows are retained. Writers leave these
fields empty, as required for master data and account labels.
Once that boundary passes, a bad row is omitted and following rows continue.
Each issue includes a one-based physical `line` and a `field`; `path` retains
the zero-based source row index, including rejected rows. When present,
`column` is the one-based CSV field number. Malformed quotes and invalid UTF-8
recover at the next physical line; DATEV forbids embedded line breaks. Completely
empty data lines are skipped, while issue locations retain physical line
numbers. A file
with only header and headings can be read as zero rows. Readers and writers
hold the file in memory; applications own upload and row budgets.

The tests read the unmodified official CP1252 examples offline and check
round trips, field limits and recovery. A live import into DATEV Rechnungswesen
has not been verified. UTF-8 output supports manual import and
`accounting:extf-files`; DATEV's KrStaPv app does not support Unicode.

Sources (checked 2026-11-30): DATEV Developer Portal
[Debitoren/Kreditoren](https://developer.datev.de/de/file-formats/details/datev-format/format-description/debitorskreditors),
[Sachkontenbeschriftung](https://developer.datev.de/de/file-formats/details/datev-format/format-description/gl-account-description),
[Header](https://developer.datev.de/de/file-formats/details/datev-format/format-description/header),
[character set](https://developer.datev.de/de/file-formats/details/datev-format/character-set),
[Import/Export](https://developer.datev.de/de/file-formats/details/datev-format/importexport),
and the [official sample archive](https://developer.datev.de/assets/Musterdaten_DATEV_Format_0_7f9322b9cc.zip).
See the [typed master-data example](../examples/datev-master-data.ts).

## Generate SEPA credit transfers

```ts
import { sepa } from "@k2b/stdlib/finance";

const result = sepa.serialize({
  format: "sepa-sct-pain.001.001.09-gbic-5",
  currency: "EUR",
  createdAt: "2026-09-11T12:34:56.000Z",
  messageId: "example-batch-1",
  paymentInformationId: "example-payment-1",
  debtorName: "Example & Partners",
  debtorIban: "DE89370400440532013000",
  executionDate: "2026-09-14",
  rows: [
    {
      endToEndId: "example-transfer-1", amount: "12.30",
      creditorName: "Recipient (Example)", creditorIban: "NL91ABNA0417164300",
      remittance: "Example 'train' & meal",
    },
    {
      endToEndId: "example-transfer-2", amount: "0.01",
      creditorName: "Second recipient", creditorIban: "NL91ABNA0417164300",
      creditorBic: "ABNANL2A", remittance: "Example adjustment",
    },
  ],
});
if (!result.ok) throw new Error(JSON.stringify(result.error));
result.data.bytes;        // UTF-8 XML; inputs checked, no runtime XSD check
result.data.rowCount;     // 2
result.data.total;        // "12.31"
```

These accounts and IDs illustrate syntax only; do not submit the example files.

This API generates ordinary SCT in EUR using pain.001.001.09, DK GBIC 5, with one
`PmtInf` block, one debtor, one execution date, `TRF`, `SEPA`, `SLEV`, and batch
booking enabled. It does not support instant payments, direct debits, addresses,
other currencies, multiple debtors, or structured remittance information.

| Field | Supported values |
|---|---|
| Message, payment-information, and end-to-end IDs | 1–35 basic SEPA characters; no leading/trailing slash or `//` |
| `endToEndId` | Unique within the file; no persistent duplicate protection |
| `debtorName`, `creditorName` | 1–70 characters |
| `debtorIban`, `creditorIban` | Canonical uppercase SEPA IBAN; structure and checksum checked; no spaces or QR-IBANs |
| `debtorBic`, `creditorBic` | Optional valid BIC, at most 11 characters |
| `executionDate` | Real ISO date, year 0001–9999, preserved without moving it to today |
| `amount` | `0.01` through `999999999.99` |
| `remittance` | Required unstructured text, 1–140 characters |

Names and remittance accept the DK Appendix 3 v3.9 section 2.1 repertoire:
ASCII letters/digits, spaces, `+ ? / : ( ) . , ' -`, and the German extensions
`Ä Ö Ü ä ö ü ß & * $ %`. Unsupported characters (including double quotes, angle
brackets, other accented letters, and emoji) and blank-only values fail with
field paths. Accepted text is preserved and XML-escaped, never transliterated.
Past-execution-date warnings remain application policy.

Without a debtor BIC, the existing protocol placeholder
`<Othr><Id>NOTPROVIDED</Id></Othr>` is emitted; without a creditor BIC, `CdtrAgt` is
omitted. No bank data is invented. Bank acceptance, account ownership, successful
import, and payment execution are not guaranteed by input or schema validation.

## Optional full XSD validation

Import the checker explicitly wherever full schema validation is required:

```ts
import { sepa } from "@k2b/stdlib/finance";
import { validateSepaXml, sepaSchemaSha256 } from "@k2b/stdlib/finance/validate";

const file = sepa.serialize(batch); // batch: SepaBatch
if (!file.ok) throw new Error(JSON.stringify(file.error));

const validation = await validateSepaXml(
  new TextDecoder().decode(file.data.bytes),
);
if (!validation.ok) throw new Error(JSON.stringify(validation.error));

// Only after success: persist these exact bytes and, if needed, the schema hash.
await storeValidatedFile(file.data.bytes, sepaSchemaSha256); // application function
```

A successful serialization result means the supported input rules passed.
It does not claim XSD validation. If your application requires that check,
treat every failed validation (including unavailable WASM) as a failure; never
silently fall back to unchecked output. The serializer and validator are usable
independently. Tests validate generated examples and boundary values against the
pinned XSD regardless of whether consumers choose runtime validation.

## Offline validation and runtime requirements

The pinned XSD is the existing Grids copy of `pain.001.001.09_GBIC_5.xsd`, from
[DK supplementary documents](https://www.ebics.de/de/datenformate/ergaenzende-dokumente),
archive `DK-TVS_SEPA_GBIC_5zzglISO_Originale.zip`, retrieved by the Cloud project on
11 September 2026. The original header is dated 1 April 2025. Comments and
annotations are retained, with LF line endings. It is embedded as a TypeScript
string to avoid filesystem or schema-fetch requirements.

SHA-256: `35cfe972a636392704fd930c3e0496fc05b95ff891deb635b168dcdabf3c08a3`.

Every schema check verifies that hash. Validation uses `libxml2-wasm@0.6.0` with
`XML_PARSE_NONET`, `XML_PARSE_NO_XXE`, and `XML_PARSE_NO_SYS_CATALOG`. No external
input provider is installed. DTD, CDATA, and comments are rejected before parsing;
XInclude is not processed and schema-location hints do not replace the local XSD.
The checked schema has no imports or includes. XML, validator, and schema objects
are disposed after each call; global parser configuration is not changed.

`validateSepaXml` checks schema validity only: the DK schema covers more features
than this serializer and does not enforce control-sum equality or application
identity policy. Use `serialize` for the supported SCT subset, typed input checks,
and computed totals; call `validateSepaXml` separately for XSD validation.

Bun, Chromium, and a browser Web Worker are verified. Modern Web Crypto and
WebAssembly are required for schema validation. The validator's WASM is embedded
in its JavaScript package; no separate runtime WASM download is needed.

Ordinary finance browser builds need no special configuration. Only when
bundling the optional validator, keep its conditional Node-only `module` import
external. Splitting keeps the dynamically loaded engine in a separate chunk:

```ts
await Bun.build({
  entrypoints: ["./app.ts"],
  target: "browser",
  splitting: true,
  external: ["module"],
  outdir: "./dist",
});
```

This setting does not supply a browser polyfill. The import occurs only in the
validator's Node branch. Other bundlers must handle that conditional import too.
Applications own memory/input budgets; Grids' 10,000-row and 5 MiB limits are not
format rules and are not imposed by this serializer. Both serializers build the
whole file in memory.

See the runnable [two-format example](../examples/finance.ts) and the
[Grids integration proposal](./finance-grids-integration.md).

For CII E-Invoice XML generation and XML/PDF reading, see [E-Invoices](./einvoice.md).

## Validate configuration before rows exist

`datev.validateHeader(unknown)` returns `FinanceResult<DatevHeader>`;
`sepa.validateHeader(unknown)` returns `FinanceResult<SepaHeader>`. These strict
objects contain the format configuration without `rows` or `createdAt`. SEPA
headers also exclude `messageId` and `paymentInformationId`. All types are
exported from `@k2b/stdlib/finance`; no internal schemas are needed.

```ts
const checked = sepa.validateHeader({
  format: "sepa-sct-pain.001.001.09-gbic-5", currency: "EUR",
  debtorName: "Example GmbH", debtorIban: "DE89370400440532013000",
  executionDate: "2026-09-14",
});
```

Header validation shares the batch's field rules and DATEV fiscal-period checks.
It does not check row dates, account lengths against individual postings,
end-to-end uniqueness, or batch totals. Assemble the complete batch with real
runtime metadata and run `validate` or `serialize` again. Unknown fields fail;
project application configuration to the public header shape first.

See [finance conformance and migration](./finance-conformance.md) for independent
checks, supported boundaries, and the Grids replacement contract.
