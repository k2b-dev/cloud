import { installPageSwap, swapPage } from "@k2b/ssr/nav";
import { hydrate } from "solid-js/web";
import { Orders } from "./v2-editable-table.fixture";

const root = document.getElementById("root")!;
if (root.dataset.navRoot !== undefined) {
  installPageSwap();
  Object.assign(window, { __swapPage: swapPage });
}
hydrate(() => <Orders scene={root.dataset.scene ?? ""} />, root);
root.dataset.hydrated = "";
