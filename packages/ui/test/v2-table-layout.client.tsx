import { hydrate } from "solid-js/web";
import type { TableLayoutValue } from "../src/v2";
import { TableLayoutFixture } from "./v2-table-layout.fixture";

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __layoutInitial?: TableLayoutValue;
  }
}
hydrate(() => <TableLayoutFixture initial={window.__layoutInitial} />, document.getElementById("root")!);
window.__k2Mounted = true;
