import { hydrate } from "solid-js/web";
import { Fixture } from "./v2-button-reason.fixture";

declare global {
  interface Window {
    __k2Hydrated?: boolean;
    __k2Rendered?: boolean;
    /** Forms sent (counted by the page before any script of Solid, and stopped there). */
    __k2Submits?: number;
    /** The fallback of the Suspense around a button was put in the page at some time. */
    __k2Fallback?: boolean;
    /** Changes the reason of the button "Prüfen"; `undefined` enables it. */
    __k2SetReason?: (reason: string | undefined) => void;
  }
}

// Hydrates the server markup in #root: the development build of Solid throws on any node it cannot find.
const root = document.getElementById("root");
if (!root) throw new Error("button-reason: #root is missing");
hydrate(() => <Fixture />, root);
window.__k2Hydrated = true;
