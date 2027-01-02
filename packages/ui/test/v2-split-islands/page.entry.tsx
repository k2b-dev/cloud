import { mount } from "../../../ssr/src/mount";
import { attachWorkspaces } from "../../src/v2";
import { Column, type ColumnChange } from "./column";
import { Whole } from "./whole";

declare global {
  interface Window {
    /** The page's frame entry, which a test runs before, between or after its islands. */
    __attach: () => void;
    __detach: () => void;
    /** Mounts the island at `index` in the page, as its script does when it arrives. */
    __wake: (index: number) => void;
    __change: (change: ColumnChange) => void;
    __loaded?: boolean;
  }
}

window.__attach = () => {
  window.__detach = attachWorkspaces();
};
window.__wake = (index) => {
  const element = document.querySelectorAll<HTMLElement>("solid-island, solid-client")[index];
  if (!element) throw new Error(`no island ${index}`);
  element.dataset.at = String(index);
  const at = `${element.localName}[data-at="${index}"]`;
  if (element.dataset.file === "Whole.island.tsx") mount(Whole, at);
  else mount(Column, at);
};
window.__change = (detail) => window.dispatchEvent(new CustomEvent("column", { detail }));
window.__loaded = true;
