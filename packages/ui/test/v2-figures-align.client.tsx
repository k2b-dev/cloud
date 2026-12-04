import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Nav, Pane, Section, Table, Tabs, Workspace } from "../src/v2";

// Where figures line up and where they read (figures-align.browser.test.ts): a sidebar whose count changes live beside
// a dot, tabs and a section head with counts, and a table with a number, an article code and a date in text columns
// beside a count and an amount at the end. `window.__k2SetCount(n)` sets the live count, as a new approval would.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2SetCount?: (count: number) => void;
  }
}

type Return = { id: string; article: string; arrived: string; pieces: number; amount: string };
const rows: Return[] = [
  { id: "R-2611-0118", article: "K7M HGT 118", arrived: "03.11.", pieces: 11, amount: "1.118,10 €" },
  { id: "R-2611-0121", article: "B11 TZU 411", arrived: "11.11.", pieces: 2, amount: "84,00 €" },
];

const [count, setCount] = createSignal(1);
window.__k2SetCount = setCount;

const root = document.getElementById("root");
if (!root) throw new Error("figures-align: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace
        sidebar={
          <Nav
            title="Waren"
            icon="package"
            groups={[
              {
                items: [
                  { label: "Wartet", icon: "clock", href: "#wartet", count: count(), dot: "warn" },
                  { label: "Retouren", icon: "truck-return", href: "#retouren", count: 12, current: true },
                  { label: "Archiv", icon: "archive", href: "#archiv", count: 118 },
                ],
              },
            ]}
          />
        }
      >
        <Pane
          label="Retouren"
          head={
            <Bar
              start={
                <Tabs
                  label="Ansichten"
                  items={[
                    { label: "Alle", count: 118, href: "#alle", current: true },
                    { label: "Offen", count: 11, href: "#offen" },
                  ]}
                />
              }
            />
          }
        >
          <Section title="Retouren vom 11.11." count={11}>
            <Table
              label="Retouren"
              rows={rows}
              columns={[
                { title: "Nr.", cell: (row) => row.id },
                { title: "Artikel", cell: (row) => row.article },
                { title: "Eingang", cell: (row) => row.arrived },
                { title: "Stück", cell: (row) => row.pieces, align: "end" },
                { title: "Betrag", cell: (row) => row.amount, align: "end" },
              ]}
            />
          </Section>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
