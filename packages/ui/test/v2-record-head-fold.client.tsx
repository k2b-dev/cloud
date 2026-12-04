import { hydrate, render } from "solid-js/web";
import { Fixture } from "./v2-record-head-fold.fixture";

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** The record's name: short, or long enough that its deeds no longer fit beside it. */
    __foldName: string;
    /** The record is a detail with its way back, as on a list's page. */
    __foldBack?: boolean;
    /** The deeds without a menu of their own: the head and its line each show a "…" of their own for what folds. */
    __foldNoMenu?: boolean;
  }
}

// The head of src/v2/record-head-fold.browser.test.ts: hydrates the server's markup where #root holds it, else draws it.
const root = document.getElementById("root");
if (!root) throw new Error("record-head-fold: #root is missing");
const props = { name: window.__foldName, back: window.__foldBack, noMenu: window.__foldNoMenu };
if (root.firstElementChild) hydrate(() => <Fixture {...props} />, root);
else render(() => <Fixture {...props} />, root);
window.__k2Mounted = true;
