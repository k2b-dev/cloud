import { hydrate } from "solid-js/web";
import { TableFitFixture } from "./v2-table-fit.fixture";

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

// The server's page of src/v2/table-fit.browser.test.ts, hydrated.
const root = document.getElementById("root");
if (!root) throw new Error("table fit: #root is missing");
hydrate(() => <TableFitFixture />, root);
window.__k2Mounted = true;
