import { installPageSwap } from "@k2b/ssr/nav";
import { hydrate } from "solid-js/web";
import { SearchAbove } from "./v2-search-above.fixture";

const root = document.getElementById("root")!;
// first, as on a Cloud page: it keeps the place of the page for a reload, Back and Forward
installPageSwap();
hydrate(() => <SearchAbove {...window.__searchAboveScene} />, root);
root.dataset.hydrated = "";
