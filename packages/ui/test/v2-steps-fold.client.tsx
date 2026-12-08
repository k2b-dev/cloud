import { hydrate, render } from "solid-js/web";
import { StepsFoldFixture, type StepsFoldProps } from "./v2-steps-fold.fixture";

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** The fixture's props, the same the server drew with. */
    __stepsFold: StepsFoldProps;
  }
}

// The way of src/v2/steps-fold.browser.test.ts: hydrates the server's markup where #root holds it, else draws it.
const root = document.getElementById("root");
if (!root) throw new Error("steps-fold: #root is missing");
const way = () => <StepsFoldFixture {...window.__stepsFold} />;
if (root.firstElementChild) hydrate(way, root);
else render(way, root);
window.__k2Mounted = true;
