import { createSignal } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import { FilterBar, Input, Pane, Workspace } from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

const query = defineListQuery({
  key: "orders",
  sort: { fixed: { field: "number", direction: "asc", label: "Number" } },
  search: { label: "Search orders" },
  fields: {
    status: field.choice({
      label: "Status",
      required: "open",
      multiple: false,
      options: [
        { value: "open", label: "Open" },
        { value: "paid", label: "Paid" },
      ],
    }),
    place: field.choice({ label: "Delivery destination", multiple: false, options: [{ value: "north", label: "North workshop" }] }),
    year: field.choice({ label: "Financial year", multiple: false, options: [{ value: "2026", label: "2026" }] }),
    buyer: field.lookup({ label: "Buyer", load: async () => ({ items: [] }), resolve: async () => [] }),
    delivery: field.choice({
      label: "Additional delivery instructions",
      multiple: false,
      options: [{ value: "collect", label: "Collect at workshop" }],
    }),
  },
});

export const Demo = () => {
  const [state, setState] = createSignal(query.parse("?status=paid&place=north&year=2026&buyer=deleted&q=oak").state);
  return (
    <LocaleProvider locale="en">
      <Workspace>
        <Pane
          label="Orders"
          status={
            <FilterBar
              query={query}
              state={state()}
              onChange={setState}
              fields={["status", "place", "year", "buyer"]}
              search={
                <Input
                  type="search"
                  label="Search orders"
                  value={state().search ?? ""}
                  onInput={(value) => setState(query.set(state(), "q", value) ?? state())}
                />
              }
            />
          }
        />
      </Workspace>
    </LocaleProvider>
  );
};
