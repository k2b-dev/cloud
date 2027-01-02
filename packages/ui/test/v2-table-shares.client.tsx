import { hydrate } from "solid-js/web";
import { Fixture, type Shares } from "./v2-table-shares.fixture";

declare global {
  interface Window {
    /** The fixture's props, as the server drew it. */
    __sharesProps?: Shares;
    __k2Hydrated?: boolean;
  }
}

// The server's page of src/v2/table-shares.browser.test.ts hydrated.
const root = document.getElementById("root");
const props = window.__sharesProps;
if (!root || !props) throw new Error("table-shares: #root or the fixture's props are missing");
hydrate(() => <Fixture {...props} />, root);
window.__k2Hydrated = true;
