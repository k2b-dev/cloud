import { hydrate } from "solid-js/web";
import { CellsFixture, type CellsWindow } from "./v2-cell-actions.fixture";

declare global {
  interface Window {
    __cellActions: CellsWindow;
    __k2Mounted?: boolean;
  }
}

// Hydrates the server's markup: the development build of Solid throws on any node it cannot find.
const root = document.getElementById("root");
if (!root) throw new Error("cell actions: #root is missing");
hydrate(() => <CellsFixture {...window.__cellActions.look} />, root);
window.__k2Mounted = true;
