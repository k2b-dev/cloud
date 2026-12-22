import { hydrate } from "solid-js/web";
import { IconForm } from "./v2-icon-input.fixture";

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

hydrate(() => <IconForm locale={document.documentElement.lang} />, document.getElementById("root")!);
window.__k2Mounted = true;
