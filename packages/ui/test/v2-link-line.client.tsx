import { hydrate, render } from "solid-js/web";
import { LinkLineFixture, loadLate } from "./v2-link-line.fixture";

declare global {
  interface Window {
    __linkLineReady?: boolean;
    /** The words that come late are there. */
    __linkLineLoad?: () => void;
    /** Draws the page anew in the browser alone, before the late words. */
    __linkLineDraw?: () => void;
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("link line: #root is missing");
const dispose = hydrate(() => <LinkLineFixture />, root);
window.__linkLineLoad = () => void loadLate(true);
window.__linkLineDraw = () => {
  dispose();
  root.replaceChildren();
  loadLate(false);
  render(() => <LinkLineFixture />, root);
};
window.__linkLineReady = true;
