# camt.052 account reports

Use the [finance peers and errors](finance.md). Import `camt` from
`@k2b/stdlib/finance`. Supply a decoded standalone XML Document in
`urn:iso:std:iso:20022:tech:xsd:camt.052.001.08`.

```text
camt.parse: (xml: string, options?: CamtParseOptions) => FinanceResult<CamtDocument>
```

For the optional ISO XSD check import `validateCamtXml` and `camtSchemaSha256`
from `@k2b/stdlib/finance/validate`.

```text
validateCamtXml: (xml: string, options?: CamtLimits) => Promise<FinanceResult<void>>
```

```text
type CamtLimits = {
  maxCharacters?: number;
  maxElements?: number;
  maxDepth?: number;
};
type CamtParseOptions = CamtLimits & {
  invalidBalances?: "reject" | "report";
};
```

Both calls accept positive safe integer limits. Defaults are 10485760 UTF-16
code units, 250000 elements and depth 64. DTDs fail. Only the reader accepts
`invalidBalances`. Default `"reject"` fails the file. With `"report"`, show
every `CamtBalanceIssue` in `report.balanceIssues`. Its index counts original
balances from zero. Invalid entry amounts still reject the file.

```ts
import { camt } from "@k2b/stdlib/finance";

function balanceIssues(xml: string) {
  const result = camt.parse(xml, { invalidBalances: "report" });
  if (!result.ok) throw new Error(result.error.message);
  return result.data.reports.flatMap(report => report.balanceIssues ?? []);
}
```

Read `CamtDocument.reports` as `CamtReport[]`. Each report holds a `CamtAccount`,
`CamtBalance` values and `CamtEntry` records. Each entry can contain
`CamtEntryDetails` groups with `CamtTransaction` records. Avoid double counting.
Keep `CamtAmount` decimal text and currency separate from `CamtDirection`
(`CRDT` or `DBIT`) and reversal. Preserve `CamtCode` status and `CamtDate` precision.
Inspect `CamtBankTransactionCode`, `CamtParty` and the full `CamtXmlElement`
tree at `result.data.document` for additional details. Reconcile independently.

Missing transaction amounts and directions stay absent. Never inherit them from the
enclosing entry or infer a zero balance from a missing value. Pending and proprietary
statuses do not establish payment completion. Handle reversals, deduplication and
missing report pages in the application. Retain the original XML for byte-exact storage.
