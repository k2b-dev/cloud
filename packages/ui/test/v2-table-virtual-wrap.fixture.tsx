import { createSignal } from "solid-js";
import { Button, FilterBar, Illustration, Pane, RecordHead, Table, Tabs, Text, Workspace } from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

/**
 * A record's head over a large table that scrolls itself (src/v2/table-virtual-wrap.browser.test.ts): the record's tabs, a
 * fact with a link, a filter bar as the pane's status and the table as its column, windowed (`virtual`) or a large
 * table (`grid`); with `phone`, a narrow pane shows the phone's list of the rows. `back` adds the pane's way back,
 * `sheet` makes the pane a detail in a phone's sheet, `group` groups the rows by their reason, and `late` leaves the
 * filter bar out until `__headShrinksStatus` brings it.
 */
export type Shrinks = { table: "virtual" | "grid"; phone?: boolean; back?: boolean; sheet?: boolean; group?: boolean; late?: boolean };

declare global {
  interface Window {
    /** Filters the table down to nothing (its empty state) or back to all its rows. */
    __headShrinksEmpty?: (empty: boolean) => void;
    /** Shows the filter bar as the pane's status, or takes it away. */
    __headShrinksStatus?: (shown: boolean) => void;
  }
}

const query = defineListQuery({
  key: "table-wrap.filters",
  fields: {
    ort: field.choice({
      label: "Ort",
      common: true,
      options: [
        { value: "a", label: "Regal A" },
        { value: "b", label: "Regal B" },
      ],
    }),
  },
  sort: { options: { name: { label: "Name" } }, default: { field: "name", direction: "asc" } },
});

const things = ["Biedermeier-Kommode", "Kristallkaraffe", "Kerzenleuchter", "Meissener Teller"];
const rows = Array.from({ length: 214 }, (_, index) => ({
  key: `P-${index}`,
  name: `Posten ${index + 1} · ${things[index % 4]}`,
  reason: index % 5 === 0 ? "aussortiert" : "nicht verkauft",
  place: `Regal R${(index % 4) + 1}`,
  first: index < 107,
}));

export const Fixture = (props: Shrinks) => {
  const [empty, setEmpty] = createSignal(false);
  const [status, setStatus] = createSignal(!props.late);
  if (typeof window !== "undefined") {
    window.__headShrinksEmpty = setEmpty;
    window.__headShrinksStatus = setStatus;
  }
  return (
    <Workspace>
      <Pane
        label="Margarete Lindqvist"
        back={props.back || props.sheet ? { label: "Retouren", href: "#retouren" } : undefined}
        detail={props.sheet}
        phone={props.sheet ? "sheet" : undefined}
        head={
          <RecordHead
            avatar={{ name: "Margarete Lindqvist" }}
            name="Margarete Lindqvist"
            meta="Kundin 10511 · Retouren aus dem Lager"
            actions={
              <>
                <Button icon="arrow-back-up">Zurück an Kundin (214)</Button>
                <Button variant="primary" icon="trash">
                  Darf weg (214)
                </Button>
              </>
            }
            facts={[
              { label: "Stand", value: "frei ab 16.02.2027" },
              { label: "Retouren", value: "198 nicht verkauft, 16 aussortiert" },
              { label: "Vertrag", value: <Text href="#vertrag">VT-2610-00012</Text> },
            ]}
            tabs={
              <Tabs
                label="Ansichten"
                items={[
                  { label: "Anstehend", count: 33, href: "#anstehend" },
                  { label: "Wartet", count: 181, href: "#wartet" },
                  { label: "Alle", count: 214, href: "#alle", current: true },
                ]}
              />
            }
          />
        }
        status={status() ? <FilterBar query={query} state={query.parse("").state} onChange={() => {}} results="214 Posten" /> : undefined}
      >
        <Table
          label="Posten"
          rows={empty() ? [] : rows}
          empty={{ illustration: <Illustration name="filter" />, text: "Keine Posten mit diesem Filter." }}
          rowKey={(row) => row.key}
          sticky={props.table === "grid"}
          phone={props.phone ? (row) => ({ lines: [row.name, `${row.reason} · ${row.place}`] }) : undefined}
          virtual={props.table === "virtual" ? { restoreKey: "table-wrap" } : undefined}
          group={
            props.group
              ? (row) => (row.first ? { key: "first", head: () => "Erste Hälfte" } : { key: "second", head: () => "Zweite Hälfte" })
              : undefined
          }
          columns={[
            { title: "Posten", cell: (row) => row.name },
            { title: "Grund", cell: (row) => row.reason },
            { title: "Ort", cell: (row) => row.place },
          ]}
        />
      </Pane>
    </Workspace>
  );
};
