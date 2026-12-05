import { hydrate } from "solid-js/web";
import { Fixture } from "./v2-list-keys.fixture";

declare global {
  interface Window {
    __k2Hydrated?: boolean;
    /** What the server sent, cloned before hydration, for the test to compare with the live page. */
    __k2Sent?: Node;
    /** `keydown` listeners added to the document while the lists hydrated. */
    __documentKeys?: number;
  }
}

// Counts the `keydown` listeners that hydration adds to the document: the lists must add none (their keys stay theirs).
// Solid's delegated events are one listener per event name for the whole page, added when the modules load, before.
const root = document.getElementById("root");
if (!root) throw new Error("list keys: #root is missing");
let documentKeys = 0;
const add = document.addEventListener;
document.addEventListener = new Proxy(add, {
  apply(target, self, args) {
    if (args[0] === "keydown") documentKeys += 1;
    return Reflect.apply(target, self, args);
  },
});
hydrate(() => <Fixture />, root);
document.addEventListener = add;
window.__documentKeys = documentKeys;
window.__k2Hydrated = true;
