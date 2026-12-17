import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Button, FilterBar, Inline, Input, List, Nav, navRail, Pane, Row, Section, Table, Text, Tiles, Workspace } from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

// A table with column widths whose first column drops away in a narrow pane (src/v2/table-drop.browser.test.ts): the
// code of 120 px leaves, the name keeps its 200 px, and the amount, the last column, takes the rest of the row.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __tableDetail?: boolean;
    __shippingFilters?: boolean;
  }
}

type Order = { code: string; name: string; sum: string };
const orders: Order[] = [
  { code: "AU-1042", name: "Einbauschrank Familie Oswald", sum: "12.480,00 €" },
  { code: "AU-1043", name: "Treppe Haus am Hang", sum: "640,00 €" },
  { code: "AU-1044", name: "Küche Lindqvist", sum: "95,00 €" },
];

const root = document.getElementById("root");
if (!root) throw new Error("table-drop: #root is missing");
const ListWithDetail = () => {
  const query = defineListQuery({
    key: "orders",
    fields: {
      bids: field.numberRange({ label: "Bids" }),
      amount: field.numberRange({ label: "Amount" }),
      stock: field.bool({ label: "Stock", labels: { yes: "available", no: "sold" } }),
    },
    sort: { fixed: { field: "id", direction: "asc", label: "Order" } },
  });
  const [state, setState] = createSignal(query.parse("?bids=0..0&amount=100..200&stock=yes").state);
  const [current, choose] = createSignal<string>();
  const rows = Array.from({ length: 80 }, (_, i) => ({ ...orders[i % 3]!, code: "Order " + i }));
  return (
    <Workspace
      collapsible={navRail}
      sidebarCollapsed={!!current()}
      sidebar={<Nav title="Orders" icon="file" groups={[{ items: [{ icon: "file", label: "All", href: "#" }] }]} />}
      detail={400}
      detailEmpty={{ widen: true }}
    >
      <Pane.Split>
        <Pane
          scrollKey="orders"
          label="Orders"
          status={
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
              <div style="width:240px">
                <Input type="search" label="Search orders" />
              </div>
              <FilterBar variant="toolbar" query={query} state={state()} onChange={setState} />
            </div>
          }
        >
          <Table
            label="Orders"
            rows={rows}
            rowKey={(row) => row.code}
            current={current()}
            open={(row) => ({ href: "#" + row.code })}
            rowAction={(row) => ({
              icon: "info-circle",
              label: "Preview " + row.code,
              pressed: current() === row.code,
              onClick: () => choose(current() === row.code ? undefined : row.code),
            })}
            menu={(row) => [{ label: "Copy " + row.code, onClick: () => {} }]}
            columns={[
              { title: "Order", cell: (row) => row.code, rest: true, width: { fixed: 210 } },
              { title: "Name", cell: (row) => row.name, from: 900, width: { fixed: 340 } },
              { title: "Amount", cell: (row) => row.sum, from: 570, width: { fixed: 230 } },
            ]}
          />
        </Pane>
        <Show when={current()}>
          {(key) => (
            <Pane
              detail
              label="Details"
              width={{ min: 340, default: 400 }}
              head={<Bar start={key()} end={<Button onClick={() => choose(undefined)}>Close</Button>} />}
            >
              <Tiles
                titleLines={2}
                variant="media"
                items={[
                  {
                    icon: "file",
                    title:
                      "A long title with a few more words to wrap across two lines of this preview without pushing other controls away",
                    href: "#file",
                  },
                ]}
              />
            </Pane>
          )}
        </Show>
      </Pane.Split>
    </Workspace>
  );
};
const ShippingFilters = () => {
  const query = defineListQuery({
    key: "shipping",
    fields: {
      status: field.choice({ label: "Stand", options: [{ value: "due", label: "Noch nicht bezahlt" }] }),
      method: field.choice({ label: "Versandart", options: [{ value: "parcel", label: "Paket" }] }),
    },
    sort: { fixed: { field: "id", direction: "asc", label: "Bestellung" } },
  });
  const [state, setState] = createSignal(query.parse("?status=due&method=parcel").state);
  return (
    <LocaleProvider locale="de">
      <div style="width:336px;display:flex;align-items:start">
        <FilterBar variant="toolbar" query={query} state={state()} onChange={setState} results="12 Treffer" />
      </div>
    </LocaleProvider>
  );
};
render(
  () =>
    window.__shippingFilters ? (
      <ShippingFilters />
    ) : window.__tableDetail ? (
      <ListWithDetail />
    ) : (
      <Workspace>
        <Pane label="Aufträge">
          <List label="Related">
            <Row
              href="#related"
              lines={[
                "Details",
                <Inline>
                  <Text>Order address</Text>
                  <Button href="#customer">Customer</Button>
                </Inline>,
              ]}
            />
          </List>
          <Section title="Aufträge" count="3">
            <Table
              label="Aufträge"
              rows={orders}
              columns={[
                { title: "Auftrag", cell: (row) => row.code, width: { fixed: 120 }, drop: true },
                { title: "Name", cell: (row) => row.name, width: { min: 160, default: 200 } },
                { title: "Betrag", cell: (row) => row.sum, align: "end" },
              ]}
            />
          </Section>
        </Pane>
      </Workspace>
    ),
  root,
);
window.__k2Mounted = true;
