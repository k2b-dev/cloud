import { render } from "solid-js/web";
import { useMenuLevels } from "../src/v2/behavior/menu";

// The adapter's contract for handlers (behavior/adapter.tsx): an author's handler for an event type that core also
// handles runs first, and its `preventDefault` skips core's. A menu's trigger: core opens it on ArrowDown; the author's
// handler notes every key in `window.__k2AdapterOrder` and cancels it while `window.__k2AdapterCancel` is set. `Menu keepFocus`
// stands on this contract (test of src/v2/behavior/adapter-handlers.browser.test.ts).

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2AdapterOrder: string[];
    __k2AdapterCancel?: boolean;
  }
}

window.__k2AdapterOrder = [];
const Fixture = () => {
  const level = useMenuLevels(() => ({
    onOpenChange: (open: boolean) => {
      if (open) window.__k2AdapterOrder.push("core opened");
    },
  }));
  return (
    <>
      <level.Trigger
        onKeyDown={(event: KeyboardEvent) => {
          window.__k2AdapterOrder.push("author");
          if (window.__k2AdapterCancel) event.preventDefault();
        }}
      >
        Menü
      </level.Trigger>
      <level.Popup>
        <level.Item value="eins" label="Eins">
          Eins
        </level.Item>
      </level.Popup>
    </>
  );
};

const root = document.getElementById("root");
if (!root) throw new Error("adapter handlers: #root is missing");
render(() => <Fixture />, root);
window.__k2Mounted = true;
