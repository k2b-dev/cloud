import { createSignal } from "solid-js";
import { Button, Chip } from "../../src/v2";

declare global {
  interface Window {
    __k2Presses?: () => number;
    __k2Mode?: (on: boolean) => void;
    __k2Busy?: (on: boolean) => void;
  }
}

// Props an app writes as conditions, which a press reads: the button's `disabled`, `onClick` and `onNavigate`, a chip's
// `onClick`. Each read happens in a click handler, outside any owner.
export function Demo() {
  const [mode, setMode] = createSignal(true);
  const [busy, setBusy] = createSignal(true);
  const locked = () => false;
  let presses = 0;
  const press = () => presses++;
  const nothing = () => {};
  window.__k2Presses = () => presses;
  window.__k2Mode = setMode;
  window.__k2Busy = setBusy;
  return (
    <div>
      <Button disabled={mode() ? busy() : locked()} onClick={mode() ? press : press}>
        Senden
      </Button>
      <Button href="#weiter" onNavigate={mode() ? press : nothing}>
        Weiter
      </Button>
      <Chip onClick={mode() ? press : nothing}>Filter</Chip>
    </div>
  );
}
