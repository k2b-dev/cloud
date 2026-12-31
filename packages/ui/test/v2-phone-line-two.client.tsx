import { For, type JSX, Show } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Chip, type MenuEntry, Pane, type RowAction, Section, Table, Tools, Workspace } from "../src/v2";

// The second line of a phone row (src/v2/phone-line-two.browser.test.ts): one table per case, each with one row whose
// second line is longer than the screen, below a time. The cases differ in what stands at the end of that line.
// `?icon` gives each row a lead.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

type Case = {
  name: string;
  marks?: () => JSX.Element;
  menu?: () => readonly MenuEntry[];
  action?: () => RowAction | undefined;
};

const menu = () => [{ label: "Umbenennen", onClick: () => {} }];
const chip = () => <Chip status="warn">Offen</Chip>;
const cases: Case[] = [
  // nothing stands at the end of the second line
  { name: "none" },
  { name: "marks-false", marks: () => false },
  { name: "marks-empty-text", marks: () => "" },
  { name: "marks-show", marks: () => <Show when={false}>{chip()}</Show> },
  { name: "marks-list", marks: () => [false, <Show when={false}>{chip()}</Show>] },
  { name: "marks-tools", marks: () => <Tools>{false}</Tools> },
  { name: "menu", menu },
  { name: "menu-marks-false", menu, marks: () => false },
  // something stands there
  { name: "chip", marks: chip },
  { name: "menu-chip", menu, marks: chip },
  { name: "shortcut", action: () => ({ icon: "phone", label: "Anrufen", onClick: () => {} }) },
  { name: "shortcut-marks-false", action: () => ({ icon: "phone", label: "Anrufen", onClick: () => {} }), marks: () => false },
  { name: "shortcut-none", action: () => undefined },
];

const icon = new URLSearchParams(location.search).has("icon");
const words = "Vier Leuchten für das Treppenhaus, bitte vor neun Uhr am Hintereingang klingeln und den Hund nicht wecken";

const root = document.getElementById("root");
if (!root) throw new Error("phone line two: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Aufträge">
          <For each={cases}>
            {(each) => (
              <Section title={each.name}>
                <div data-case={each.name}>
                  <Table
                    label={each.name}
                    rows={[each]}
                    rowKey={(row) => row.name}
                    columns={[{ title: "Auftrag", cell: () => "Galerie Spree", rest: true }]}
                    menu={each.menu}
                    rowAction={each.action}
                    phone={() => ({
                      lines: ["Galerie Spree", words],
                      time: "1.284,00 €",
                      ...(icon ? { mark: { icon: "lamp" } } : {}),
                      ...(each.marks ? { marks: each.marks() } : {}),
                    })}
                  />
                </div>
              </Section>
            )}
          </For>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
