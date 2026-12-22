import { hydrate } from "solid-js/web";
import { Toolbar } from "./v2-filter-toolbar-compact.fixture";

const root = document.getElementById("root")!;
hydrate(() => <Toolbar search={location.search} />, root);
document.body.dataset.hydrated = "";
