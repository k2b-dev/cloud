import { hydrate } from "solid-js/web";
import { Fixture, type PhoneRows } from "./v2-table-phone-rows.fixture";

declare global {
  interface Window {
    /** The fixture's table, as the server drew it. */
    __phoneRowsProps?: PhoneRows;
    __k2Hydrated?: boolean;
  }
}

// The server's page of src/v2/table-phone-rows.browser.test.ts hydrated.
const root = document.getElementById("root");
const props = window.__phoneRowsProps;
if (!root || !props) throw new Error("table-phone-rows: #root or the fixture's table is missing");
hydrate(() => <Fixture {...props} />, root);
window.__k2Hydrated = true;
