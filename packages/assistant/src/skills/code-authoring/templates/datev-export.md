# DATEV-Export für September

A personal Code page with a link to a DATEV 700/13 EUR Buchungsstapel for
September 2026. Replace the fictional user ID, consultant/client numbers and
account length with approved accounting configuration. Adapt the query to
the Code's existing postings table; export posted accounting values rather
than inferring accounts or tax keys from labels.

<!-- check: personal -->
```ts
import { app, db, html, datevCsv, type DatevPosting } from "@sdk";

const ALLOWED_USER = "00000000-0000-4000-8000-0000000000aa";
app.use(async (c, next) => {
  if (c.user?.id !== ALLOWED_USER) return c.text("Forbidden", 403);
  return next();
});

async function* septemberCsv() {
  const csv = datevCsv({
    format: "datev-700-13", currency: "EUR", createdAt: new Date().toISOString(),
    consultantNumber: "29098", clientNumber: "55003", accountLength: 4,
    fiscalYearStart: "2026-01-01", periodStart: "2026-09-01", periodEnd: "2026-09-30",
    label: "September 2026", finalize: false,
  });
  yield csv.header;
  let after = "";
  while (true) {
    const rows = await db.query<DatevPosting & { id: string }>(
      "SELECT id, amount, direction, account, counterAccount, documentDate, documentNumber, text, taxKey FROM postings WHERE documentDate >= ? AND documentDate <= ? AND id > ? ORDER BY id LIMIT ?",
      ["2026-09-01", "2026-09-30", after, 100],
    );
    if (rows.length === 0) return;
    for (const { id: _id, ...posting } of rows) yield csv.row(posting);
    after = rows[rows.length - 1]!.id;
  }
}

app.get("/", () => html`
  <title>DATEV export for September</title>
  <main class="page">
    <h1>DATEV export for September</h1>
    <p>Export the postings from 1 to 30 September 2026.</p>
    <a class="button" href="./datev-2026-09.csv">Download DATEV CSV</a>
  </main>
`);
app.get("/datev-2026-09.csv", c => c.file(septemberCsv(), {
  name: "datev-2026-09.csv", type: "text/csv; charset=utf-8",
}));
export default app;
```

`csv.header` includes the UTF-8 BOM, the batch header and column names.
`csv.row(posting)` formats one posting with semicolons, DATEV quoting and
CRLF. Amounts are positive fixed-cent strings such as `"123.45"`; direction
is `"S"` or `"H"`. Keep the source values validated, including document
numbers, dates, account numbers and tax keys. The formatter refuses invalid
amounts, directions, dates outside the period and overlong accounts.

No array holds the month's postings. Each query returns one page and each row
is yielded to `c.file`. The browser downloads the result without passing file
bytes into the frame. The operator's Code limits bound the download and the
number of source queries. A source or limit failure fails the download.
