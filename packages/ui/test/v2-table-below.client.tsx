import { hydrate } from "solid-js/web";
import { BelowFixture, type BelowSnapshot } from "./v2-table-below.fixture";

declare global {
  interface Window {
    __belowSnapshot: BelowSnapshot;
    __belowReady?: boolean;
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("table below: #root is missing");
hydrate(() => <BelowFixture {...window.__belowSnapshot} />, root);
window.__belowReady = true;
