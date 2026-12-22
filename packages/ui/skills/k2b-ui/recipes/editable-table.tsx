// Recipe: a workshop edits one field at a time. Table owns the draft. The local save stands in for a service
// that checks access, validates one change against a revision and returns the confirmed order.
import {
  Bar,
  Button,
  ColumnMenu,
  createTableLayout,
  Dot,
  Empty,
  FilterBar,
  Illustration,
  Inline,
  Input,
  ListOrder,
  Pane,
  Table,
  type TableSaveResult,
  Text,
  tableOrder,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { defineListQuery, field, type ListQueryStateOf } from "@k2b/ui/v2/list-query";
import { createMemo, createSignal, Show } from "solid-js";

const choices = [
  { value: "draft", label: "Entwurf" },
  { value: "review", label: "In Prüfung" },
  { value: "approved", label: "Freigegeben" },
] as const;
const stages = [...choices, { value: "closed", label: "Abgeschlossen" }] as const;
type Order = {
  id: string;
  revision: number;
  title: string;
  customer: string;
  status: (typeof stages)[number]["value"];
  gross: number; // cents
  due: string;
  revoked?: boolean;
  imported?: boolean;
};

function order(id: string, title: string, customer: string, status: Order["status"], wholeEuros: number, due: string): Order {
  return { id, revision: 1, title, customer, status, gross: wholeEuros * 100, due };
}
const orders = [
  order("A-1042", "Einbauschrank Flur", "Familie Oswald", "draft", 1280, "2026-11-28"),
  order("A-1047", "Küchenfront Eiche", "Architekturbüro Winter", "closed", 3420, "2026-12-02"),
  order("A-1051", "Regal Archiv", "Stadtwerke Auental", "draft", 760, "2026-12-05"),
  order("A-1055", "Tischplatte Esche", "Anne Bauer", "review", 380, "2026-12-08"),
  order("A-1059", "Garderobe", "Emma Becker", "closed", 1840, "2026-12-09"),
  order("A-1063", "Badschrank", "Familie Berg", "draft", 460, "2026-12-10"),
  order("A-1067", "Wandregal Eiche", "Elif Aydin", "closed", 348, "2026-12-12"),
  order("A-1071", "Sitzbank", "Florian Hahn", "review", 480, "2026-12-13"),
  order("A-1075", "Schubladen", "Familie Oswald", "closed", 230, "2026-12-14"),
  order("A-1079", "Bücherwand", "Schule am Markt", "closed", 2670, "2026-12-15"),
  order("A-1083", "Küchentisch", "Lena Winter", "closed", 860, "2026-12-16"),
  order("A-1087", "Fensterbank", "Haus am See", "draft", 320, "2026-12-17"),
  order("A-1091", "Schreibtisch", "Familie Lang", "closed", 1140, "2026-12-18"),
  order("A-1095", "Beistelltisch", "Büro Peters", "draft", 295, "2026-12-19"),
  order("A-1099", "Türen erneuern", "Lena Hoffmann", "closed", 1230, "2026-12-20"),
  order("A-1103", "Bettgestell", "Lukas Maier", "closed", 1140, "2026-12-21"),
  order("A-1107", "Lesepult", "Bibliothek Mitte", "review", 210, "2026-12-22"),
  order("A-1111", "Bilderrahmen", "Atelier Weber", "draft", 140, "2026-12-23"),
  order("A-1115", "Vitrine", "Museum am See", "closed", 3100, "2026-12-24"),
  order("A-1119", "Kleiderhaken", "Familie Berg", "closed", 95, "2026-12-03"),
  order("A-1123", "Küchenregal", "Familie Bauer", "draft", 180, "2026-12-04"),
  order("A-1127", "Stehpult", "Büro Feld", "closed", 640, "2026-12-06"),
  order("A-1131", "Treppe aufarbeiten", "Praxis Winter", "closed", 2170, "2026-12-07"),
  order("A-1135", "Eckbank", "Pension Engel", "closed", 1190, "2026-12-08"),
  order("A-1139", "Trennwand", "Praxis am Markt", "closed", 1640, "2026-12-09"),
  order("A-1143", "Regal für Akten", "Kanzlei Roth", "closed", 570, "2026-12-10"),
  order("A-1147", "Bank am Eingang", "Hotel am Hafen", "closed", 1670, "2026-12-11"),
  order("A-1151", "Konferenztisch", "Kontor West", "closed", 1900, "2026-12-12"),
  order("A-1155", "Hocker Eiche", "Galerie Stadtmitte", "draft", 130, "2026-12-13"),
  order("A-1159", "Kisten für Werkzeuge", "Simon Groß", "closed", 220, "2026-12-14"),
  order("A-1163", "Schuhregal", "Alex Müller", "review", 270, "2026-12-15"),
  order("A-1167", "Raumteiler", "Emil Weber", "closed", 875, "2026-12-16"),
  order("A-1171", "Kücheninsel", "Familie Freund", "closed", 5390, "2026-12-17"),
  order("A-1175", "Türrahmen", "Altes Rathaus", "draft", 320, "2026-12-18"),
];

const query = defineListQuery({
  key: "workshop",
  fields: {
    status: field.choice({ label: "Zustand", options: stages, common: true }),
    gross: field.numberRange({ label: "Brutto", unit: "€", common: true, presets: [{ min: 500 }] }),
  },
  search: { label: "Auftrag oder Kunde" },
  sort: {
    options: {
      id: { label: "Auftragsnummer" },
      title: { label: "Auftrag" },
      customer: { label: "Kunde" },
      status: { label: "Zustand" },
      gross: { label: "Brutto", directions: ["desc", "asc"] },
      net: { label: "Netto", directions: ["desc", "asc"] },
      due: { label: "Fällig" },
    },
    default: { field: "id", direction: "asc" },
  },
  group: { status: { label: "Zustand" }, customer: { label: "Kunde" } },
});

const stage = (row: Order) => stages.find((item) => item.value === row.status)!.label;
const badge = (row: Order) => (
  <Text>
    <Dot status={row.status === "draft" ? "app" : row.status === "review" ? "warn" : "new"} /> {stage(row)}
  </Text>
);
const net = (row: Order) => Math.round((row.gross * 100) / 119);
const euro = (cents: number) =>
  `${(cents / 100).toLocaleString("de-DE", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })} €`;
const readOnly = (row: Order) => {
  if (row.revoked) return "Dein Schreibrecht für diesen Auftrag wurde entzogen. Die Änderung wurde nicht gespeichert.";
  if (row.status === "closed") return "Dieser Auftrag ist abgeschlossen. Die gesamte Zeile ist schreibgeschützt.";
};
const imported = (row: Order) => (row.imported ? "Der Bruttobetrag stammt aus dem Import." : undefined);
const required = (value: string) => (value.trim() ? undefined : "Bitte einen Wert eingeben.");
const amountError = (cents: number) =>
  cents > 0 && cents < 10_000_000_000 ? undefined : "Bitte einen positiven Betrag unter 100 Millionen Euro eingeben.";

type Scene =
  | "amount"
  | "customer"
  | "longText"
  | "scrollText"
  | "choice"
  | "date"
  | "locked"
  | "computed"
  | "conflict"
  | "revoked"
  | "retry"
  | "grouped";
const customerName = "Architekturbüro Winter und Partner, Planung für den Umbau der historischen Werkstatt in der Altstadt";
const description = `${customerName}
Die historische Werkstatt bleibt bis Mitte März geschlossen. Die Schranktüren aus Eichenholz werden nummeriert und zur Aufarbeitung abgenommen.

Für den Wiedereinbau sind auch die originalen Beschläge vorgesehen. Anlieferung und Termin bitte mit der Bauleitung abstimmen.

Für die zweite Etage sind weitere Einbauschränke geplant. Die Maße dafür nehmen wir beim nächsten Ortstermin vor Ort auf.`;

function samples(scene?: Scene) {
  return orders.map((row) => {
    if (row.id === "A-1042" && (scene === "longText" || scene === "scrollText"))
      return { ...row, customer: scene === "longText" ? customerName : description };
    if (row.id === "A-1051" && scene === "locked") return { ...row, imported: true };
    return row;
  });
}

type Change =
  | { title: string }
  | { customer: string }
  | { gross: number }
  | { status: (typeof choices)[number]["value"] }
  | { due: string };

export default function EditableTable(props: { scene?: Scene }) {
  const [book, setBook] = createSignal(samples(props.scene));
  const [state, setState] = createSignal<ListQueryStateOf<typeof query>>(
    query.parse(props.scene === "grouped" ? "group=status" : "").state,
  );
  const sorting = tableOrder({ query, state, onChange: setState });
  const rows = createMemo(() => {
    const { filters, search, group, sort } = state();
    const needle = search?.trim().toLowerCase();
    const found = book().filter((row) => {
      if (needle && ![row.id, row.title, row.customer].some((word) => word.toLowerCase().includes(needle))) return false;
      if (filters.status && !filters.status.includes(row.status)) return false;
      const euros = row.gross / 100;
      return euros >= (filters.gross?.min ?? 0) && euros <= (filters.gross?.max ?? Infinity);
    });
    const name = group === "status" ? stage : (row: Order) => row.customer;
    const value = (row: Order) => (sort.field === "net" ? net(row) : sort.field === "status" ? stage(row) : row[sort.field]);
    return found.sort((a, b) => {
      const byGroup = group && name(a).localeCompare(name(b), "de");
      const x = value(a),
        y = value(b);
      const delta = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "de");
      return byGroup || (sort.direction === "asc" ? delta : -delta) || a.id.localeCompare(b.id);
    });
  });
  const groups = createMemo(() => {
    const field = state().group;
    if (!field) return;
    const totals = new Map<string, { count: number; cents: number }>();
    for (const row of rows()) {
      const sum = totals.get(row[field]) ?? { count: 0, cents: 0 };
      sum.count++;
      sum.cents += row.gross;
      totals.set(row[field], sum);
    }
    return (row: Order) => {
      const sum = totals.get(row[field])!;
      return {
        key: `${field}:${row[field]}`,
        head: () => (field === "status" ? stage(row) : row.customer),
        count: String(sum.count),
        meta: `${euro(sum.cents)} brutto`,
      };
    };
  });

  // Simulate one failed request, concurrent change or revocation per example. Only a
  // confirmed non-write permits retry. A conflict requires reopening the current row.
  const toast = useToast();
  let first = true;
  function replace(next: Order) {
    setBook((before) => before.map((row) => (row.id === next.id ? next : row)));
  }
  async function save(snapshot: Order, change: Change, signal: AbortSignal): Promise<TableSaveResult> {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 320);
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
    signal.throwIfAborted();
    let current = book().find((row) => row.id === snapshot.id)!;
    if (first) {
      first = false;
      if (props.scene === "retry") return { kind: "retry", message: "Speichern fehlgeschlagen. Dein Entwurf ist noch da." };
      if (props.scene === "revoked") current = { ...current, revoked: true };
      if (props.scene === "conflict") current = { ...current, revision: current.revision + 1, gross: 153_000 };
    }
    const reason = readOnly(current) ?? ("gross" in change ? imported(current) : undefined);
    if (reason) {
      replace(current);
      return { kind: "blocked", message: reason };
    }
    if (current.revision !== snapshot.revision) {
      replace(current);
      return {
        kind: "conflict",
        message: "Inzwischen geändert. Dein Entwurf wurde nicht übernommen.",
      };
    }
    replace({ ...current, ...change, revision: current.revision + 1 });
    const visible = rows().some((row) => row.id === snapshot.id);
    toast(visible ? "Änderung gespeichert." : "Gespeichert. Der Auftrag liegt außerhalb des Filters.", { status: "ok" });
  }

  const layout = createTableLayout<Order>({
    initial: props.scene === "date" ? { shown: ["due"] } : props.scene === "computed" ? { shown: ["net"] } : undefined,
    columns: [
      {
        id: "title",
        title: "Auftrag",
        cell: (row) => ({ lines: [row.title, row.id] }),
        sort: sorting.by("title"),
        rest: true,
        hideable: false,
        width: { min: 178, default: 286 },
        editor: {
          input: "text",
          value: (row) => row.title,
          validate: required,
          save: (row, value, { signal }) => save(row, { title: value.trim() }, signal),
        },
      },
      {
        id: "customer",
        title: "Kunde",
        cell: (row) => row.customer,
        sort: sorting.by("customer"),
        width: { min: 146, default: 200 },
        editor: {
          input: "text",
          value: (row) => row.customer,
          validate: required,
          save: (row, value, { signal }) => save(row, { customer: value.trim() }, signal),
        },
      },
      {
        id: "status",
        title: "Zustand",
        cell: badge,
        sort: sorting.by("status"),
        width: { min: 162, default: 228 },
        editor: {
          input: "select",
          value: (row) => row.status,
          options: choices,
          save: async (row, value, { signal }) => {
            const option = choices.find((item) => item.value === value);
            if (!option) return { kind: "invalid", message: "Wähle einen gültigen Zustand." };
            return save(row, { status: option.value }, signal);
          },
        },
      },
      {
        id: "gross",
        title: "Brutto",
        cell: (row) => euro(row.gross),
        align: "end",
        sort: sorting.by("gross"),
        width: { min: 158, default: 178 },
        from: props.scene === "date" ? 850 : undefined,
        editor: {
          input: "number",
          unit: "€",
          scale: 2,
          value: (row) => row.gross,
          validate: amountError,
          readOnlyReason: imported,
          save: (row, gross, { signal }) => save(row, { gross }, signal),
        },
      },
      {
        id: "net",
        title: "Netto",
        readOnlyReason: "Netto wird aus dem Bruttobetrag berechnet.",
        cell: (row) => euro(net(row)),
        align: "end",
        sort: sorting.by("net"),
        width: { min: 136, default: 156 },
        from: props.scene === "date" ? 1080 : 840,
      },
      {
        id: "due",
        title: "Fällig",
        cell: (row) => row.due.split("-").reverse().join("."),
        sort: sorting.by("due"),
        width: { min: 128, default: 228 },
        from: 1040,
        editor: {
          input: "date",
          value: (row) => row.due,
          save: (row, due, { signal }) => save(row, { due }, signal),
        },
      },
    ],
  });
  const space = () => layout.space() ?? Infinity;
  const sortWithoutHeader = () =>
    space() < 768 ||
    layout.columns().some((column) => column.sort?.direction && !layout.visible(column) && !layout.value().hidden?.includes(column.id));
  const count = () => (rows().length === book().length ? `${rows().length} Aufträge` : `${rows().length} von ${book().length}`);
  let input: HTMLInputElement | HTMLTextAreaElement | undefined;
  const search = (text: string) => {
    const next = query.set(state(), "q", text);
    if (next) setState(next);
    else if (input) input.value = state().search ?? "";
  };
  return (
    <Workspace>
      <Pane
        label="Aufträge"
        head={
          <Bar
            start={<Text type="lead">Aufträge</Text>}
            end={
              <>
                <Show when={sortWithoutHeader()}>
                  <ListOrder query={query} state={state()} history="manual" onChange={setState} sort="icon" grouping={false} />
                </Show>
                <Show when={space() >= 660 && space() < 768}>
                  <ColumnMenu layout={layout} />
                </Show>
              </>
            }
          />
        }
        status={
          <FilterBar
            statements="below"
            query={query}
            history="manual"
            state={state()}
            onChange={setState}
            search={
              <Input
                ref={input}
                type="search"
                icon="search"
                label="Auftrag oder Kunde"
                placeholder={space() < 660 ? "Suchen" : "Auftrag oder Kunde"}
                value={state().search ?? ""}
                onInput={search}
                end={
                  <Show when={state().search}>
                    <Button
                      variant="ghost"
                      label="Suche leeren"
                      icon="x"
                      onClick={() => {
                        search("");
                        input?.focus();
                      }}
                    />
                  </Show>
                }
              />
            }
            icons={{ status: "circle-dashed", gross: "currency-euro" }}
            sheetResults={count()}
            quick={
              <Inline>
                <Text type="meta" muted>
                  {count()}
                </Text>
                <ListOrder query={query} state={state()} history="manual" onChange={setState} sort={false} />
              </Inline>
            }
            end={<ColumnMenu layout={layout} />}
          />
        }
      >
        <Show
          when={rows().length}
          fallback={
            <Empty
              illustration={<Illustration name="search" />}
              title="Keine passenden Aufträge"
              text="Ändere die Suche oder {action}."
              inlineAction={{
                label: "setz Suche und Filter zurück",
                onClick: () => {
                  setState(({ group, sort }) => ({ filters: {}, sort, group }));
                  input?.focus();
                },
              }}
            />
          }
        >
          <Table
            label="Aufträge"
            rows={rows()}
            rowKey={(row) => row.id}
            readOnlyReason={readOnly}
            columns={layout}
            group={groups()}
            phone={(row) => ({ lines: [row.title, row.customer], time: euro(row.gross), marks: stage(row) })}
          />
        </Show>
      </Pane>
    </Workspace>
  );
}

export const states = {
  amount: () => <EditableTable scene="amount" />,
  customer: () => <EditableTable scene="customer" />,
  longText: () => <EditableTable scene="longText" />,
  scrollText: () => <EditableTable scene="scrollText" />,
  choice: () => <EditableTable scene="choice" />,
  date: () => <EditableTable scene="date" />,
  locked: () => <EditableTable scene="locked" />,
  computed: () => <EditableTable scene="computed" />,
  conflict: () => <EditableTable scene="conflict" />,
  revoked: () => <EditableTable scene="revoked" />,
  retry: () => <EditableTable scene="retry" />,
  grouped: () => <EditableTable scene="grouped" />,
};
