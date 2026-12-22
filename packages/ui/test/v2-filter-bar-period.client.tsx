import { hydrate } from "solid-js/web";
import { Invoices } from "./v2-filter-bar-period.fixture";

const root = document.getElementById("root")!;
hydrate(() => <Invoices search={location.search} path={location.pathname} />, root);
root.dataset.hydrated = "";
