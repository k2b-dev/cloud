import { createSignal } from "solid-js";
import { Pane, Pending, type PendingItem, Table, Workspace } from "../src/v2";

const inventory: PendingItem[] = [
  { mark: { icon: "package" }, count: 12, label: "Etiketten drucken", detail: "Lager West", href: "#labels" },
  { mark: { icon: "box" }, label: "Klebe­band wird knapp", detail: "Nur noch eine Rolle", onOpen: () => {} },
  { mark: { icon: "truck" }, count: 3, label: "Retouren prüfen", detail: "Seit gestern", href: "#returns" },
  {
    mark: { icon: "receipt" },
    count: 2,
    label: "Belege prüfen",
    amount: "182,30 €",
    due: { label: "Heute", tone: "warn" },
    href: "#receipts",
  },
];
const rows = Array.from({ length: 2000 }, (_, i) => ({ id: String(i), name: "Position " + i, group: String(Math.floor(i / 200)) }));
declare global {
  interface Window {
    __pendingShow: (sample: "inventory" | "returns" | "office" | "long" | "none") => void;
  }
}
export const Demo = () => {
  const [items, setItems] = createSignal(inventory);
  if (typeof window !== "undefined")
    window.__pendingShow = (sample) =>
      setItems(
        sample === "none"
          ? []
          : sample === "returns"
            ? inventory.slice(0, 3)
            : sample === "office"
              ? inventory.slice(1)
              : sample === "long"
                ? inventory.map((item) => ({ ...item, label: item.label.repeat(10), detail: "Sonderfall mit einer langen Beschreibung" }))
                : inventory,
      );
  return (
    <Workspace>
      <Pane label="Bestand">
        <Pending title="Anstehend" items={items()} />
        <Table
          label="Artikel"
          rows={rows}
          virtual={{}}
          rowKey={(row) => row.id}
          select={{ selected: [], onChange: () => {}, all: "Alles auswählen", row: (row) => row.name }}
          group={(row) => ({ key: row.group, head: () => "Gruppe " + row.group })}
          columns={[
            {
              title: "Artikel",
              mark: () => ({ icon: "package" }),
              cell: (row) => row.name,
              rest: true,
              width: { min: 220, default: 400 },
              sort: { onSort: () => {} },
            },
            { title: "Nummer", cell: (row) => row.id, width: { fixed: 110 } },
          ]}
        />
      </Pane>
    </Workspace>
  );
};
