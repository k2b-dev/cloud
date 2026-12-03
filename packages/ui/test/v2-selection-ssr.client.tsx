import { hydrate } from "solid-js/web";
import { Fixture } from "./v2-selection-ssr.fixture";

declare global {
  interface Window {
    __k2Hydrated?: boolean;
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("selection-ssr: #root is missing");
hydrate(() => <Fixture />, root);
window.__k2Hydrated = true;
