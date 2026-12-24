# Inventarliste als CSV

A personal Code page with one download link. The file route reads the Code's
own inventory table in pages and yields CSV rows. Replace the fictional user
ID and adapt the table/columns to the inventory you already store. The page
and the file route both check the visitor before reading data.

<!-- check: personal -->
```ts
import { app, db, html } from "@sdk";

const ALLOWED_USER = "00000000-0000-4000-8000-0000000000aa";
app.use(async (c, next) => {
  if (c.user?.id !== ALLOWED_USER) return c.text("Forbidden", 403);
  return next();
});

// Quote text and prevent spreadsheet programs from interpreting it as a formula.
const cell = (value: string) => `"${(/^[\s\uFEFF]*[=+\-@\t\r]/u.test(value) ? "'" : "") + value.replaceAll('"', '""')}"`;

async function* inventoryCsv() {
  yield "\uFEFFID;Name;Quantity\r\n";
  let after = "";
  while (true) {
    // 100 rows keep each database answer inside the SDK bridge budget.
    const rows = await db.query<{ id: string; name: string; quantity: number }>(
      "SELECT id, name, quantity FROM inventory WHERE id > ? ORDER BY id LIMIT ?", [after, 100],
    );
    if (rows.length === 0) return;
    for (const row of rows) yield `${cell(row.id)};${cell(row.name)};${row.quantity}\r\n`;
    after = rows[rows.length - 1]!.id;
  }
}

app.get("/", () => html`
  <title>Inventory export</title>
  <main class="page">
    <h1>Inventory export</h1>
    <p>Download the inventory as a CSV file.</p>
    <a class="button" href="./inventory.csv">Download inventory</a>
  </main>
`);
app.get("/inventory.csv", c => c.file(inventoryCsv(), { name: "inventory.csv", type: "text/csv; charset=utf-8" }));
export default app;
```

The browser saves the file; the frame never receives its bytes. Keep the data
source paginated and yield each row instead of collecting the file. The
operator's file-byte, elapsed-time and SDK-call budgets still apply. A failed
download is reported by the browser; retry by selecting the link again.
