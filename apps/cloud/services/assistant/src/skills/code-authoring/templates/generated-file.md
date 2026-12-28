# Template: generate a file and pass it to an app

Create a CSV report, then pass its FileRef to a destination Action. Generation
is a read operation; the destination's Action controls storage, permissions,
confirmation and idempotency. Replace the fictional `imports.import` with an
Action from `code_sdk` that declares a write stream and a `file` input.
Read the `core` SDK declarations for the generation helpers.

Owner: personal Code. The receiving app must allow the Action to run unattended.
Files also accepts a FileRef through `files.entry(id).file.save.v1`, with its existing
confirmation rules; it cannot run unattended. Mail accepts a FileRef through
`mail.mailbox(id).draft.attachment.import.v1`, with its draft-write policy.

<!-- check: personal -->
```ts
import { app, sheet, imports } from "@sdk";

app.schedule({ cron: "0 8 * * 1", timeZone: "Europe/Berlin", name: "weekly-file", title: "Weekly file" }, async c => {
  const file = await sheet.toCsv({
    name: "weekly.csv",
    rows: [{ item: "Example", amount: 12.5 }],
    delimiter: ";",
  });
  await imports.import({ file, idempotencyKey: `weekly-file:${c.scheduledAt ?? c.runId}` });
});
export default app;
```

Use `pdf.render({ name, html })`, `sheet.toOds({ name, sheets })`,
`finance.datev({ name, batch })`, `finance.sepa({ name, batch })` or
`chart.render({ name, chart })` in the same position. Each returns a FileRef,
never bytes. Finance batches use stdlib's exact decimal strings, explicit IDs
and dates; serialization neither submits a payment nor sends the file.

A run can generate at most 64 files, each up to 50 MiB, within a combined
250 MiB budget. In-progress and failed generation also reserve budget.
Each input fits the 256 KiB capability request budget. Temporary output expires
after ten minutes; the FileRef also expires with the run. After an uncertain
write, inspect the destination before repeating it with the same business key.

## A large file, row by row

A call carries at most 32 KiB, which is a few hundred rows. For more, give the
rows one by one from a generator. Read the next page of the source inside the
generator when the rows come from an app.

<!-- check: personal -->
```ts
import { app, core, imports } from "@sdk";

async function* stockRows() {
  for (let number = 1; number <= 20_000; number++) {
    yield { article: `A-${String(number).padStart(5, "0")}`, stock: number % 120, price: 4.5 };
  }
}

app.schedule({ cron: "0 8 * * 1", timeZone: "Europe/Berlin", name: "stock-file", title: "Stock file" }, async c => {
  const file = await core.file.sheet.rowsToCsv.v1({ name: "stock.csv", rows: stockRows() });
  await imports.import({ file, idempotencyKey: `stock-file:${c.scheduledAt ?? c.runId}` });
});
export default app;
```

The result is the same CSV and the same FileRef. `columns` names the header;
without it a generator's first row does. `core.file.text.fromPieces.v1({ name,
mediaType, pieces })` does the same for text. In a test, the generator runs
against the real limits, and the reply of the call is the FileRef as usual:

<!-- fixture -->
```json
{
  "version": 1,
  "name": "20,000 rows become one file",
  "now": 1794211200000,
  "seed": 1,
  "mocks": [
    {
      "operation": "core.file.sheet.rows-to-csv.v1",
      "target": null,
      "replies": [{ "ok": true, "data": { "id": "fake-file-ref", "name": "stock.csv", "mediaType": "text/csv", "size": 400000 } }]
    },
    { "operation": "imports.import", "target": null, "replies": [{ "ok": true, "data": { "imported": true } }] }
  ],
  "runs": [
    {
      "entrypoint": "stock-file",
      "expect": { "ok": true, "calls": [{ "operation": "core.file.sheet.rows-to-csv.v1" }, { "operation": "imports.import" }] }
    }
  ]
}
```
