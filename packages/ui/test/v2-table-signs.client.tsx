import { hydrate } from "solid-js/web";
import { SignsFixture, type SignsSnapshot } from "./v2-table-signs.fixture";

declare global {
  interface Window {
    __signsSnapshot: SignsSnapshot;
    __signsReady?: boolean;
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("table signs: #root is missing");
hydrate(() => <SignsFixture {...window.__signsSnapshot} />, root);
window.__signsReady = true;
