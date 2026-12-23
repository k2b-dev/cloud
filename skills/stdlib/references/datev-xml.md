# DATEV XML packages

Use the [finance peers and error contract](finance.md). The synchronous
`@k2b/stdlib/finance` writer produces ZIP bytes without checking XSDs.

```text
datevXml.validate: (input: unknown) => FinanceResult<DatevXmlPackage>
datevXml.serialize: (input: DatevXmlPackage) => FinanceResult<DatevXmlFile>
```

```text
type DatevXmlFileDocument =
  | {
      dataFile: string;
      xml: string;
      amount: string;
      files: string[];
    }
  | {
      dataFile?: never;
      xml?: never;
      amount?: never;
      files: string[];
    };
type DatevXmlFile = {
  bytes: Uint8Array;
  documentXml: string;
  documents: DatevXmlFileDocument[];
  lineCount: number;
};
```

## Package input

`DatevXmlPackage` takes `format: "datev-xml-online-6.0"`, `currency: "EUR"`,
`generatorInfo` (1–40 characters), local `createdAt` (`YYYY-MM-DDTHH:mm:ss`,
2000–2099, no offset) and a nonempty `documents` array. `generatingSystem` and
`description` are optional. Each `DatevXmlDocument` uses one of four kinds.

- `accountsPayableLedger` (`DatevXmlAccountsPayable`) or `accountsReceivableLedger`
  (`DatevXmlAccountsReceivable`) needs `folder`, `documentNumber` and nonempty
  `lines` of `DatevXmlInvoiceLine`. All line amounts share one sign.
  Negative amounts mark corrections.
- `cashLedger` (`DatevXmlCash`) takes `cashRegister` with either `accountNumber`
  or `name`. Each `DatevXmlCashLine` needs `text` up to 30 characters. Signs may differ.
- Both ledger forms need `period` (`YYYY-MM`), `documentDate` in that month,
  `files` and nonempty lines with nonzero fixed-cent strings such as `"-12.30"`.
  A `guid` is optional and requires a file.
- `documentImage` (`DatevXmlDocumentImage`) takes only `kind`, `guid` and nonempty
  `files`. Use a bare hexadecimal GUID in 8-4-4-4-12 form. Reuse its exact case
  as `documentGuid` on matching CSV postings. Images add no ledger XML or lines.
  Check `entry.dataFile !== undefined` before using `xml` and `amount`.
- Reuse a stable GUID for each document across exports. When bookings arrive separately
  by CSV, test-import the package and verify that images are archived without separate
  booking proposals. Inbox routing can produce duplicate bookings. Schema validation
  cannot establish the recipient's filing configuration.

A `DatevXmlAttachment` has `name: string` and nonempty `bytes: Uint8Array`.
Use distinct file names and GUIDs across the package, ignoring case.
Keep names ASCII. The writer reserves `document.xml` and `datev-ledger-<digits>.xml`.
Use the exported `datevXmlLimits` to size a package.

Normalize DATEV text to NFC and remove leading and trailing whitespace. Unsupported
characters fail validation. Document numbers take 1–36 ASCII letters, digits or
`$%&*+-/`. Attachment basenames start with an ASCII letter or digit and contain at most
95 characters from `[A-Za-z0-9._-]`. Use an allowed extension. HEIC, WebP and ZIP are
rejected. PDF and supported image signatures are checked.

```text
documents: 4999
lines: 5000             // per ledger
filesPerDocument: 49
fileBytes: 20000000
packageBytes: 465000000
zipEntries: 65535
```

## Checked output

Import these functions from `@k2b/stdlib/finance/validate`.

```text
validateDatevXml: (xml: string, options: { schema: "document" | "ledger"; schemas: DatevXmlSchemas }) => Promise<FinanceResult<void>>
createDatevXmlPackage: (input: DatevXmlPackage, options: { schemas: DatevXmlSchemas }) => Promise<FinanceResult<DatevXmlFile>>
```

The package ships no DATEV XSD files. Obtain the archive identified by
`datevXmlSchemaSource.url` and verify `archiveSha256`. Preserve the original UTF-8 text
and CRLF line endings of the four required files. Extra files are ignored.
Supply the four
`DatevXmlSchemaFile` names in `datevXmlSchemaSha256` with their exact UTF-8
text in `DatevXmlSchemas` (`Readonly<Record<string, string>>`).
Missing files produce `validator_unavailable` and wrong hashes `schema_integrity`.
The package checker validates `document.xml` and each ledger before returning bytes.

`@k2b/stdlib/bun` exports the directory reader. It skips missing files and leaves
integrity checks to the validator.

```text
loadDatevXmlSchemas: (directory: string) => Promise<DatevXmlSchemas>
```

```ts
import { loadDatevXmlSchemas } from "@k2b/stdlib/bun";
import type { DatevXmlPackage } from "@k2b/stdlib/finance";
import { createDatevXmlPackage } from "@k2b/stdlib/finance/validate";

async function checkedPackage(input: DatevXmlPackage, directory: string) {
  const schemas = await loadDatevXmlSchemas(directory);
  return createDatevXmlPackage(input, { schemas });
}
```
