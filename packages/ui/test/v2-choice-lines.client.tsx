import { hydrate, render } from "solid-js/web";
import { Fixture, type Scene } from "./v2-choice-lines.fixture";

declare global {
  interface Window {
    __k2ChoiceScene: Scene;
    __k2Live?: boolean;
  }
}

// Hydrates the server's picture in #root (the development build of Solid throws on a node it cannot find), or draws the
// scene where the server sent none, such as an open dialog.
const root = document.getElementById("root");
if (!root) throw new Error("choice-lines: #root is missing");
(root.firstChild ? hydrate : render)(() => <Fixture scene={window.__k2ChoiceScene} />, root);
window.__k2Live = true;
