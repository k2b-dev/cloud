import { installPageSwap } from "@k2b/ssr/nav";
import { mount } from "../../ssr/src/mount";
import { Orders, Screen } from "./v2-table-alive.fixture";

declare global {
  interface Window {
    /** The page comes alive, as its islands mount: what the server drew goes, and the browser draws it again. */
    __k2Alive?: () => void;
  }
}

installPageSwap();
window.__k2Alive = () => {
  mount(Screen, 'solid-island[data-id="screen"]');
  mount(Orders, 'solid-island[data-id="table"]');
};
