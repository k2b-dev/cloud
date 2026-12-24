import { Prose } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const guide = `## Set up a new laptop

Every laptop gets an **inventory number**. Scan the code on its lid to start.

1. Assign the laptop to a person.
2. Install the current software.
3. Make a test call with support.

Questions? Write to [IT services](mailto:it@example.org).`;

const reference = `### Start the import

Run \`import\` with the folder that holds the files:

\`\`\`
import ./invoices --year 2026 --dry-run
Checked 214 files, 3 need a look
\`\`\`

Leave out \`--dry-run\` to save the result.`;

const prices = `### Delivery prices

| Region | Days | Price |
| --- | --- | ---: |
| City | 1 | 12.00 € |
| Country | 2 | 24.50 € |
| Islands | 5 | 68.00 € |

Orders above 500 € are delivered free of charge.`;

export default showcase(Prose, {
  lead: "Longer text to read: headings, lists, links, tables and code.",
  start: { content: "guide", compact: false },
  options: [
    { name: "content", values: { guide: "Guide", reference: "Code", prices: "Table", elements: "Elements" } },
    { name: "compact", label: "Compact" },
  ],
  variants: {
    Markdown: {},
    "With code": { content: "reference" },
    "With a table": { content: "prices" },
    Compact: { content: "prices", compact: true },
    "Own elements": { content: "elements" },
  },
  place: "card",
  height: 400,
  example: (p) =>
    p.content === "elements" ? (
      <Prose compact={p.compact}>
        <h2>Opening hours</h2>
        <p>
          The workshop is open from <strong>Monday to Friday</strong>. On 24 December it closes at noon.
        </p>
        <ul>
          <li>Counter: 08:00 to 17:00</li>
          <li>Collection: 09:00 to 15:00</li>
        </ul>
      </Prose>
    ) : (
      <Prose markdown={p.content === "guide" ? guide : p.content === "reference" ? reference : prices} compact={p.compact} />
    ),
});
