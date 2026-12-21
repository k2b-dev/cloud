import { hydrate } from "solid-js/web";
import { Orders } from "./v2-editable-table.fixture";

const root = document.getElementById("root")!;
hydrate(() => <Orders scene={root.dataset.scene ?? ""} />, root);
root.dataset.hydrated = "";
