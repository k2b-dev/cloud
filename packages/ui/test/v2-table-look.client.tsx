import { hydrate } from "solid-js/web";
import type { TableLayoutValue } from "../src/v2";
import { type TableLook, TableLookFixture } from "./v2-table-look.fixture";

declare global {
  interface Window {
    __tableLook: { look: TableLook; initial?: TableLayoutValue };
    __k2Mounted?: boolean;
  }
}

// Hydrates the server's markup: the development build of Solid throws on any node it cannot find.
const root = document.getElementById("root");
if (!root) throw new Error("table look: #root is missing");
hydrate(() => <TableLookFixture {...window.__tableLook} />, root);
window.__k2Mounted = true;
