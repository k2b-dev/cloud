import { hydrate } from "solid-js/web";
import { SecretPage } from "./v2-input-secret.fixture";

declare global {
  interface Window {
    __k2Hydrated?: boolean;
  }
}

// Hydrates the server markup in #root: the development build of Solid throws on any node it cannot find.
const root = document.getElementById("root");
if (!root) throw new Error("input-secret: #root is missing");
hydrate(() => <SecretPage />, root);
window.__k2Hydrated = true;
