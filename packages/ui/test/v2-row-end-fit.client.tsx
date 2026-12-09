import { hydrate, render } from "solid-js/web";
import { RowEndFitFixture, type RowEndFitProps } from "./v2-row-end-fit.fixture";

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** The fixture's props, the same the server drew with. */
    __rowEndFit: RowEndFitProps;
  }
}

// The rows of src/v2/row-end-fit.browser.test.ts: hydrates the server's markup where #root holds it, else draws it.
const root = document.getElementById("root");
if (!root) throw new Error("row-end-fit: #root is missing");
const rows = () => <RowEndFitFixture {...window.__rowEndFit} />;
if (root.firstElementChild) hydrate(rows, root);
else render(rows, root);
window.__k2Mounted = true;
