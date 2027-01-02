import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Bar, FilterBar, Input, ListOrder, Pane, Workspace } from "../src/v2";
import { defineListQuery } from "../src/v2/list-query";

// The order and the grouping of a list whose values are of very different lengths (src/v2/list-order-width.browser.test.ts).

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Sort?: (field: "received" | undefined) => void;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("list order: #root is missing");

const query = defineListQuery({
  key: "stock",
  fields: {},
  sort: {
    options: { name: { label: "Name" }, received: { label: "Eingegangen am Lagerort" } },
    default: { field: "name", direction: "asc" },
  },
  group: { bin: { label: "Fach" }, consignor: { label: "Einlieferin oder Einlieferer" } },
});
const [state, setState] = createSignal(query.parse("").state);

const filtered = location.hash === "#filtered";
const order = () => <ListOrder query={query} state={state()} onChange={setState} history="manual" />;

render(
  () => (
    <Workspace>
      <Pane
        label="Lager"
        head={
          filtered ? (
            <FilterBar
              query={query}
              state={state()}
              onChange={setState}
              history="manual"
              search={<Input type="search" icon="search" label="Suchen" placeholder="Suchen" />}
              end={order()}
            />
          ) : (
            <Bar end={order()} />
          )
        }
      >
        <p>Lager</p>
      </Pane>
    </Workspace>
  ),
  root,
);
// the value a press in the menu would choose, without the menu
window.__k2Sort = (field) => setState(query.parse(field ? `sort=${field}.asc` : "").state);
window.__k2Mounted = true;
