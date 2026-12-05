import { hydrate } from "solid-js/web";
import { Fixture } from "./v2-status-shortcuts.fixture";

// The status row's shortcuts come alive on the server's markup (test/v2-status-shortcuts.fixture.tsx).

declare global {
  interface Window {
    __k2Hydrated?: boolean;
    /** Set before the client runs: the page holds the long lead with figures. */
    __k2ShortcutsLong?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("status-shortcuts: #root is missing");
hydrate(() => <Fixture long={window.__k2ShortcutsLong === true} />, root);
window.__k2Hydrated = true;
