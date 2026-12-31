import { hydrate } from "solid-js/web";
import { LinkLineFixture } from "./v2-link-line.fixture";

declare global {
  interface Window {
    __linkLineReady?: boolean;
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("link line: #root is missing");
hydrate(() => <LinkLineFixture />, root);
window.__linkLineReady = true;
