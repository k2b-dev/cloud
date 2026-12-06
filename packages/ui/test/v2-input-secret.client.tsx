import { hydrate, render } from "solid-js/web";
import { SecretDialog, SecretPage } from "./v2-input-secret.fixture";

declare global {
  interface Window {
    __k2Hydrated?: boolean;
    /** Set by the page before this bundle runs: the fields in the real dialog, which opens in the browser only. */
    __k2Dialog?: boolean;
  }
}

// Hydrates the server markup in #root: the development build of Solid throws on any node it cannot find. The dialog
// has no server markup (it opens in a layer of the page), so it renders into the empty root.
const root = document.getElementById("root");
if (!root) throw new Error("input-secret: #root is missing");
if (window.__k2Dialog) render(() => <SecretDialog />, root);
else hydrate(() => <SecretPage />, root);
window.__k2Hydrated = true;
