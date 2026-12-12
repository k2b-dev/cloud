import { hydrate } from "solid-js/web";
import { Fixture, type Widths } from "./v2-space-head-widths.fixture";

declare global {
  interface Window {
    __k2Widths?: Widths;
    __k2Hydrated?: boolean;
  }
}

// Hydrates the server markup in #root with the widths the server rendered (`__k2Widths`, set by the test).
const root = document.getElementById("root");
const widths = window.__k2Widths;
if (!root || !widths) throw new Error("space-head-widths: #root or the widths are missing");
hydrate(() => <Fixture {...widths} />, root);
window.__k2Hydrated = true;
