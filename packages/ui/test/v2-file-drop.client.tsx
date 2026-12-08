import { hydrate } from "solid-js/web";
import { Fixture } from "./v2-file-drop.fixture";

declare global {
  interface Window {
    __k2Hydrated?: boolean;
    /** What the server sent, cloned before hydration, for the test to compare with the live page. */
    __k2Sent?: Node;
  }
}

window.__k2Files = [];
const root = document.getElementById("root");
if (!root) throw new Error("file drop: #root is missing");
hydrate(() => <Fixture />, root);
window.__k2Hydrated = true;
