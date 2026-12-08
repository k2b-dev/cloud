import { render } from "solid-js/web";
import { Fixture } from "./v2-table-avatar-name.fixture";

declare global {
  interface Window {
    __k2Rendered?: boolean;
  }
}

// The same table rendered by the browser alone, for comparing its judgement with the server's markup.
const root = document.getElementById("root");
if (!root) throw new Error("table avatar name: #root is missing");
render(() => <Fixture />, root);
window.__k2Rendered = true;
