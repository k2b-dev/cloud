import { hydrate } from "solid-js/web";
import { Fixture } from "./v2-navfold.fixture";

declare global {
  interface Window {
    __navFoldHydrated?: boolean;
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("NavFold: #root is missing");
hydrate(() => <Fixture />, root);
window.__navFoldHydrated = true;
