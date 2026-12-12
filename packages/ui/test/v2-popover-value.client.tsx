import { hydrate } from "solid-js/web";
import { PopoverValueFixture } from "./v2-popover-value.fixture";

declare global {
  interface Window {
    __popoverLock?: (disabled: boolean) => void;
  }
}
const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
hydrate(() => <PopoverValueFixture />, root);
