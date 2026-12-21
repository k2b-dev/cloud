import { createSignal, onCleanup, onMount } from "solid-js";
import EditableTable, { states } from "../skills/k2b-ui/recipes/editable-table";
import { LocaleProvider } from "../src/intl/locale";
import { type Column, createTableLayout, Pane, Table, Workspace } from "../src/v2";

export function Orders(props: { scene: string }) {
  const state = Object.entries(states).find(([name]) => name === props.scene)?.[1];
  const View = props.scene === "exact" ? ExactOrder : props.scene === "virtual" ? VirtualOrders : (state ?? EditableTable);
  return (
    <LocaleProvider locale="de">
      <View />
    </LocaleProvider>
  );
}

function ExactOrder() {
  type Order = { id: string; cents: number | null; due: string };
  const [record, setRecord] = createSignal<Order>({ id: "A-1042", cents: Number.MAX_SAFE_INTEGER, due: "2026-11-28" });
  const columns: Column<Order>[] = [
    { title: "Auftrag", cell: (row) => row.id },
    {
      id: "price",
      title: "Preis",
      cell: (row) => String(row.cents ?? "–"),
      editor: {
        input: "number",
        scale: 2,
        nullable: true,
        unit: "€",
        value: (row) => row.cents,
        save: async (row, cents) => {
          setRecord({ ...row, cents });
        },
      },
    },
    {
      id: "due",
      title: "Fällig",
      cell: (row) => row.due || "–",
      editor: {
        input: "date",
        clearable: true,
        value: (row) => row.due,
        save: async (row, due) => {
          setRecord({ ...row, due });
        },
      },
    },
  ];
  return (
    <Workspace>
      <Pane label="Aufträge">
        <Table
          label="Aufträge"
          rows={[record()]}
          rowKey={(row) => row.id}
          columns={columns}
          phone={(row) => ({ lines: [row.id, String(row.cents ?? "–")], time: row.due || "–" })}
        />
      </Pane>
    </Workspace>
  );
}

// Server pushes use DOM events to run independently of focus and pointer activity during an edit.
function VirtualOrders() {
  type Order = { id: string; title: string; quantity: number; revision: number };
  const [rows, setRows] = createSignal(
    Array.from({ length: 1_000 }, (_, i) => ({
      id: `R-${1000 + i}`,
      title: i === 0 ? "Einbauschrank Flur" : `Tisch ${i}`,
      quantity: i + 1,
      revision: 1,
    })),
  );
  const [rowReason, setRowReason] = createSignal<string>();
  const [readOnly, setReadOnly] = createSignal(false);
  const [permitted, setPermitted] = createSignal(true);
  const [computed, setComputed] = createSignal(false);
  const [folded, setFolded] = createSignal(false);
  const [filtered, setFiltered] = createSignal(false);
  const [release, setRelease] = createSignal<() => void>();
  const columns = [
    {
      id: "title",
      title: "Auftrag",
      rest: true,
      width: { min: 150, default: 260 },
      cell: (row: Order) => ({ lines: [row.title, row.id] as const }),
      editor: {
        input: "text",
        value: (row: Order) => row.title,
        validate: (value: string) => (value.trim() ? undefined : "  "),
        save: async (row: Order, title: string) => {
          setRows((list) => list.map((order) => (order.id === row.id ? { ...row, title, revision: row.revision + 1 } : order)).reverse());
        },
      },
    },
    {
      id: "quantity",
      title: "Menge",
      width: { min: 140, default: 180 },
      cell: (row: Order) => String(row.quantity),
      editor: {
        input: "number",
        value: (row: Order) => row.quantity,
        save: async (row: Order, quantity: number, { signal }: { signal: AbortSignal }) => {
          document.body.dataset.writes = String(Number(document.body.dataset.writes ?? 0) + 1);
          document.body.dataset.write = `${row.id}:${row.revision}:${quantity}`;
          await new Promise<void>((resolve) => {
            setRelease(() => resolve);
            signal.addEventListener(
              "abort",
              () => {
                document.body.dataset.aborted = "";
                resolve();
              },
              { once: true },
            );
          });
          if (!signal.aborted)
            setRows((list) => list.map((order) => (order.id === row.id ? { ...row, quantity, revision: row.revision + 1 } : order)));
        },
      },
    },
  ] satisfies Column<Order>[];
  const layout = createTableLayout<Order>({
    get columns() {
      if (readOnly()) return columns.map(({ editor, ...column }) => column);
      if (!permitted()) return columns.slice(0, 1);
      return computed()
        ? columns.map((field) => (field.id === "quantity" ? { ...field, editor: undefined, readOnlyReason: "Nur lesbar" } : field))
        : columns;
    },
  });
  onMount(() => {
    const change = (e: Event) => {
      if (!(e instanceof CustomEvent)) return;
      switch (e.detail) {
        case "more":
          setRows((list) => [...list, { id: "R-2000", title: "Später", quantity: 1, revision: 1 }]);
          break;
        case "sort":
          setRows((list) => [...list].reverse());
          break;
        case "revision":
          setRows((list) => list.map((row) => (row.id === "R-1000" ? { ...row, title: "Geändert", revision: row.revision + 1 } : row)));
          break;
        case "lock":
          setRowReason("Gesperrt");
          break;
        case "blank-lock":
          setRowReason("");
          break;
        case "read-only":
          setRowReason("Nur Leserecht");
          setReadOnly(true);
          break;
        case "computed":
          setComputed(true);
          break;
        case "hide":
          layout.show("quantity", false);
          break;
        case "fold":
          setFolded((f) => !f);
          break;
        case "filter":
          setFiltered((active) => !active);
          break;
        case "remove":
          setRows((list) => list.filter((row) => row.id !== "R-1000"));
          break;
        case "revoke":
          setPermitted(false);
          break;
        case "saved":
          release()?.();
          break;
      }
    };
    window.addEventListener("orders", change);
    onCleanup(() => window.removeEventListener("orders", change));
  });
  return (
    <Workspace>
      <Pane label="Aufträge">
        <Table
          label="Aufträge"
          rows={filtered() ? rows().filter((row) => row.id !== "R-1000") : rows()}
          rowKey={(row) => row.id}
          columns={layout}
          virtual={{ lines: 2 }}
          readOnlyReason={rowReason}
          group={(row) => ({
            key: row.id.slice(0, 4),
            head: () => row.id.slice(0, 4),
            collapsed: row.id.slice(0, 4) === "R-10" && folded(),
            onCollapsedChange: setFolded,
          })}
          open={(row) => ({
            onOpen: () => {
              document.body.dataset.opened = row.id;
            },
          })}
          phone={(row) => ({ lines: [row.title, row.id] })}
        />
      </Pane>
    </Workspace>
  );
}
