import { hydrate, render } from "solid-js/web";
import { built, Fixture, type SlotName } from "./v2-slot-once.fixture";

declare global {
  interface Window {
    __k2Live?: boolean;
    /** `hydrate`: the server's page made live; `dialog`: made anew in the browser with the dialog open. */
    __slotLive: "hydrate" | "dialog";
    __slotOnly: SlotName;
    __slotBuilt: Record<string, number>;
  }
}

// The slots of src/v2/slot-once.browser.test.ts in the browser; the development build of Solid throws on a mismatch.
const root = document.getElementById("root");
if (!root) throw new Error("slot-once: #root is missing");
window.__slotBuilt = built;
if (window.__slotLive === "hydrate") hydrate(() => <Fixture only={window.__slotOnly} />, root);
else {
  root.replaceChildren();
  render(() => <Fixture only="dialog" dialog />, root);
}
window.__k2Live = true;
