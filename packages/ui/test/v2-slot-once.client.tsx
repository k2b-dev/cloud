import { hydrate } from "solid-js/web";
import { alive, built, Fixture, type SlotName, setDialogOpen, setDialogStatus } from "./v2-slot-once.fixture";

declare global {
  interface Window {
    __k2Live?: boolean;
    __slotOnly: SlotName;
    __slotBuilt: Record<string, number>;
    __slotAlive: Record<string, number>;
    __slotDialog: { open: (open: boolean) => void; status: (status: "a" | "b") => void };
  }
}

// The slots of src/v2/slot-once.browser.test.ts, hydrated from the server's page; the development build of Solid
// throws on a mismatch.
const root = document.getElementById("root");
if (!root) throw new Error("slot-once: #root is missing");
window.__slotBuilt = built;
window.__slotAlive = alive;
window.__slotDialog = { open: setDialogOpen, status: setDialogStatus };
hydrate(() => <Fixture only={window.__slotOnly} />, root);
window.__k2Live = true;
