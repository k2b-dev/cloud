import { hydrate } from "solid-js/web";
import { Fixture } from "./v2-slider-zero.fixture";

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("slider zero: #root is missing");
hydrate(() => <Fixture />, root);
window.__k2Mounted = true;
