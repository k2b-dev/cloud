import { hydrate } from "solid-js/web";
import { Fixture } from "./v2-bar-tabs.fixture";
import type { Scene } from "./v2-bar-tabs.labels";

declare global {
  interface Window {
    __k2Heads?: Scene;
    __k2Hydrated?: boolean;
  }
}

// Hydrates the server markup in #root with the heads the server rendered (`__k2Heads`, set by the test).
const root = document.getElementById("root");
const scene = window.__k2Heads;
if (!root || !scene) throw new Error("bar-tabs: #root or the heads are missing");
hydrate(() => <Fixture {...scene} />, root);
window.__k2Hydrated = true;
