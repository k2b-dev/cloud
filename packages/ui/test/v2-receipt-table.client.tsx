import { hydrate } from "solid-js/web";
import { Receipts } from "./v2-receipt-table.fixture";

const root = document.getElementById("root")!;
hydrate(() => <Receipts scene={root.dataset.scene ?? ""} />, root);
root.dataset.hydrated = "";
