import { createSignal } from "solid-js";
import { hydrate, render } from "solid-js/web";
import { hostedMenus } from "../src/v2";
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
    /** The "…" is `Menu hosted`: a host's bar (the page marks `data-k2-host-menu`) holds it on the phone. */
    __foldHosted?: boolean;
    /** `RecordHead wrap`: the whole name on as many lines as it takes. */
    __foldWrap?: boolean;
    /** How many hosted "…" the page has (`hostedMenus`). */
    __hostedCount?: () => number;
    /** Opens the hosted "…" against the host's button without focusing it, as a press in Safari does. */
    __openHosted?: () => void;
    /** Renames the record while the page is open, as a live update does. */
    __foldRename?: (name: string) => void;
  }
}
window.__hostedCount = () => hostedMenus().length;
window.__openHosted = () => {
  const button = document.querySelector<HTMLElement>("[data-k2-host-menu-button]");
  if (button) void hostedMenus()[0]?.open(button);
};
// a host's button (`data-k2-host-menu-button`) that stands in for the hosted "…": it opens that menu against itself
document.querySelector<HTMLElement>("[data-k2-host-menu-button]")?.addEventListener("click", (event) => {
  if (event.currentTarget instanceof HTMLElement) void hostedMenus()[0]?.open(event.currentTarget);
});

// The head of src/v2/record-head-fold.browser.test.ts: hydrates the server's markup where #root holds it, else draws it.
const root = document.getElementById("root");
if (!root) throw new Error("record-head-fold: #root is missing");
const [name, setName] = createSignal(window.__foldName);
window.__foldRename = setName;
const head = () => (
  <Fixture name={name()} back={window.__foldBack} noMenu={window.__foldNoMenu} hosted={window.__foldHosted} wrap={window.__foldWrap} />
);
if (root.firstElementChild) hydrate(head, root);
else render(head, root);
window.__k2Mounted = true;
