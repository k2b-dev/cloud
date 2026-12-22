import { hydrate } from "solid-js/web";
import { Chosen, Fixture, Joined, Touch } from "./v2-selection-ssr.fixture";

declare global {
  interface Window {
    __k2Hydrated?: boolean;
    /** Set before the client runs: the page holds the `Chosen` picture. */
    __k2SelChosen?: boolean;
    /** Set before the client runs: the page holds the `Joined` picture. */
    __k2SelJoined?: boolean;
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("selection-ssr: #root is missing");
const Current = root.hasAttribute("data-touch") ? Touch : window.__k2SelJoined ? Joined : window.__k2SelChosen ? Chosen : Fixture;
hydrate(() => <Current />, root);
window.__k2Hydrated = true;
