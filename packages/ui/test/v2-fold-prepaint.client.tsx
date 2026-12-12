import { hydrate } from "solid-js/web";
import { Fixture, type Scene } from "./v2-fold-prepaint.fixture";

declare global {
  interface Window {
    __k2Scene?: Scene;
    __k2Hydrated?: boolean;
  }
}

// Hydrates the server markup in #root with the scene the server rendered (`__k2Scene`, set by the test).
const root = document.getElementById("root");
const scene = window.__k2Scene;
if (!root || !scene) throw new Error("fold-prepaint: #root or the scene is missing");
hydrate(() => <Fixture {...scene} />, root);
window.__k2Hydrated = true;
