import { hydrate } from "solid-js/web";
import { Fixture, type Shrinks } from "./v2-table-virtual-wrap.fixture";

declare global {
  interface Window {
    /** The fixture's table, as the server drew it. */
    __headShrinks?: Shrinks;
    __k2Hydrated?: boolean;
  }
}

// The server's page of src/v2/table-virtual-wrap.browser.test.ts hydrated.
const root = document.getElementById("root");
const props = window.__headShrinks;
if (!root || !props) throw new Error("v2-table-virtual-wrap: #root or the fixture's table is missing");
hydrate(() => <Fixture {...props} />, root);
window.__k2Hydrated = true;
