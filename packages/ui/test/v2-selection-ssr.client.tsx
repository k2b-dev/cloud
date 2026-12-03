import { hydrate } from "solid-js/web";
import { Chosen, Fixture } from "./v2-selection-ssr.fixture";

declare global {
  interface Window {
    __k2Hydrated?: boolean;
    /** Set before the client runs: the page holds the `Chosen` picture. */
    __k2Chosen?: boolean;
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("selection-ssr: #root is missing");
hydrate(() => (window.__k2Chosen === true ? <Chosen /> : <Fixture />), root);
window.__k2Hydrated = true;
