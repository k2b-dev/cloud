# Finance

Import from `@k2b/stdlib/finance`. Install `zod`, `ibantools` and `saxes`.
PDF reading loads `pdf-lib`. Include it for TypeScript consumers that resolve
the dynamic import. For XSD validation use `@k2b/stdlib/finance/validate` with
`libxml2-wasm`, WebAssembly and Web Crypto. Match the package's peer requirements.

When bundling `@k2b/stdlib/finance/validate` for the browser with Bun, use
`external: ["module"]` for the validator's conditional Node import and `splitting: true` to retain
lazy chunks. The ordinary finance entry needs no validator-specific bundler exception.

See [DATEV XML](datev-xml.md), [CAMT](camt.md) and [E-invoices](einvoice.md).

## Errors

Narrow `FinanceResult` on `ok`. A failure carries `error.issues`.
Input errors use `BAD_INPUT` (400). Validator availability and schema
integrity failures use `INTERNAL` (500). Paths use zero-based array indices.
Parser line numbers start at one where available. `Result` and `ServiceError`
come from the root.

```text
type FinanceIssue = {
  code:
    | "unsupported_format"
    | "input_limit"
    | "invalid_input"
    | "invalid_xml"
    | "schema_mismatch"
    | "schema_integrity"
    | "validator_unavailable";
  path: (string | number)[];
  message: string;
  line?: number;
  column?: number;
};
type FinanceError = ServiceError<"BAD_INPUT" | "INTERNAL"> & { issues: FinanceIssue[] };
type FinanceResult<T> = Result<T, FinanceError>;
```

## DATEV postings

`validateHeader` checks configuration without `createdAt` or rows.
`DatevCsvHeaderSchema` is the public Zod schema including `createdAt`.
`DatevPostingSchema` checks an individual posting. Use batch validation for
cross-field checks against the header.

```text
datev.validateHeader: (input: unknown) => FinanceResult<DatevHeader>
datev.validate: (input: unknown) => FinanceResult<DatevBatch>
datev.serialize: (input: DatevBatch) => FinanceResult<DatevFile>
datevCsv: (batch: Omit<DatevBatch, "rows">) => { header: string; row: (row: DatevBatch["rows"][number]) => string }
```

```text
type DatevFile = { bytes: Uint8Array; rowCount: number; debitTotal: string; creditTotal: string };
```

- `DatevHeader` needs `format: "datev-700-13"`, `currency: "EUR"`, consultant
  and client number strings (`consultantNumber`, `clientNumber`), `fiscalYearStart`,
  `accountLength` (4–8), `periodStart`, `periodEnd`, `label` and boolean `finalize`.
  Optional `chartOfAccounts` takes two or four digits. `applicationInformation`
  accepts up to 16 characters. Keep the period within one fiscal year.
- `DatevBatch` adds a UTC `createdAt` with three fractional digits and nonempty
  `rows`. Dates use years 2000–2099. Each `DatevPosting` needs `account`,
  `counterAccount`, `documentDate` inside the period, `documentNumber`,
  `direction` (`"S"` or `"H"`) and a positive fixed-cent string `amount` up to
  `9999999999.99`. Optional fields include `text`, `taxKey` (four digits),
  `costCenter1`, `costCenter2` and `documentGuid`.
- For column 20 pass the plain GUID from [DATEV XML](datev-xml.md).
  The writer preserves case and quotes the cell `BEDI "<GUID>"`.
- `datevCsv` is incremental. It throws Error for invalid headers or postings.
  Its header includes a BOM and the column names. Header and rows include CRLF.
  Encode the concatenated text as UTF-8. Use `datev.serialize` for batch totals.

```ts
import { datevCsv, type DatevBatch } from "@k2b/stdlib/finance";

function* csvParts({ rows, ...header }: DatevBatch) {
  const csv = datevCsv(header);
  yield csv.header;
  for (const row of rows) yield csv.row(row);
}
```

## DATEV master data and labels

Use `DatevMasterDataBatch` or `DatevAccountLabelsBatch` with `{ header, rows }`.
The shared `DatevMasterDataHeader` takes consultant and client numbers,
fiscal year start, account length and `createdAt`. Label, chart and application
information are optional. Omit period, currency and finalize.

```text
datev.masterData.validateHeader: (input: unknown) => FinanceResult<DatevMasterDataHeader>
datev.masterData.validate: (input: unknown) => FinanceResult<DatevMasterDataBatch>
datev.masterData.serialize: (input: DatevMasterDataBatch) => FinanceResult<DatevMasterDataFile>
datev.masterData.parse: (bytes: Uint8Array) => DatevParsedFile<DatevMasterDataRow>
datev.accountLabels.validateHeader: (input: unknown) => FinanceResult<DatevMasterDataHeader>
datev.accountLabels.validate: (input: unknown) => FinanceResult<DatevAccountLabelsBatch>
datev.accountLabels.serialize: (input: DatevAccountLabelsBatch) => FinanceResult<DatevMasterDataFile>
datev.accountLabels.parse: (bytes: Uint8Array) => DatevParsedFile<DatevParsedAccountLabel>
```

```text
type DatevMasterDataFile = { bytes: Uint8Array; rowCount: number };
type DatevParseIssue = FinanceIssue & { line: number; field: string };
type DatevParsedFile<Row> = {
  header: DatevParsedHeader | null;
  rows: Row[];
  issues: DatevParseIssue[];
  encoding: DatevEncoding;
};
```

- Category 16/5 uses `DatevMasterDataRow`. Person accounts have `accountLength + 1`
  digits. Use `accountType: "debtor"` for leading digits 1–6 and `"creditor"`
  for 7–9. Set `recipientType` to `"2"` for company names (default),
  `"1"` for personal names or `"0"` for `unspecifiedName`. Write `euCountry` and `vatId` together or omit both.
- Readers preserve mismatched recipient names and partial `euCountry`/`vatId` pairs.
  Correct them before writing. Populated header period fields 15 and 16 produce one
  nonfatal line-1 issue and are ignored. Writers leave them empty. International postal
  codes can contain up to ten text characters. Verify their acceptance during the first
  real import.
- Category 20/3 writes `DatevAccountLabel` with `account`, `label`,
  `languageId: "de-DE"` and optional `longLabel`. `DatevParsedAccountLabel`
  also accepts `"en-GB"` and `"en-EN"`.
- Both parsers return a file directly. Check `header` and every issue.
  Bad rows are omitted. Physical lines start at one. Keep original bytes for
  unmapped fields. `DatevParsedHeader.createdAt` is optional and its UTC-shaped
  text preserves digits without establishing a time zone.
- `DatevEncoding` is `"utf-8"` with BOM or `"windows-1252"` without.
  Suspected multibyte UTF-8 without a BOM produces an encoding issue and no rows.

## SEPA credit transfers

Use `SepaHeader` with `format: "sepa-sct-pain.001.001.09-gbic-5"`,
`currency: "EUR"`, `debtorName`, `debtorIban`, optional `debtorBic` and
`executionDate`. `SepaBatch` adds UTC `createdAt` with three fractional digits,
`messageId`, `paymentInformationId` and nonempty `rows`.

```text
sepa.validateHeader: (input: unknown) => FinanceResult<SepaHeader>
sepa.validate: (input: unknown) => FinanceResult<SepaBatch>
sepa.serialize: (input: SepaBatch) => FinanceResult<SepaFile>
```

```text
type SepaFile = { bytes: Uint8Array; rowCount: number; total: string };
```

Each `SepaTransfer` needs a distinct `endToEndId`, `creditorName`, `creditorIban`,
`remittance` and a positive fixed-cent `amount` string up to `999999999.99`.
`creditorBic` is optional. Use canonical uppercase SEPA IBANs. QR-IBANs fail.
Keep amounts and totals as strings.

Payment identifiers must be nonblank, at most 35 characters and match
`[A-Za-z0-9+?/:().,' -]+`. They cannot start or end with `/` or contain `//`. Names
allow 70 characters and remittance 140. These fields additionally accept `ÄÖÜäöüß&*$%`.
Unsupported characters fail validation without transliteration.

For the pinned XSD import `validateSepaXml` and `sepaSchemaSha256` from
`@k2b/stdlib/finance/validate`. The checker rejects DTDs, comments and CDATA.
Check totals and duplicate submission separately.

```text
validateSepaXml: (xml: string) => Promise<FinanceResult<void>>
```
