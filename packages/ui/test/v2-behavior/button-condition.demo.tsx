import { createSignal } from "solid-js";
import { Button, type ButtonMutation, Chip, Menu, SelectionBar } from "../../src/v2";

declare global {
  interface Window {
    __k2Presses?: () => number;
    __k2Mode?: (on: boolean) => void;
    __k2Busy?: (on: boolean) => void;
  }
}

// Props an app writes as conditions, which a press reads: the button's `disabled`, `onClick`, `onNavigate` and
// `mutation`, a chip's `onClick`, a menu's `disabled`, a selection bar's `count` and `failure` (its Escape and its
// measuring). Each read happens in a handler, an observer or a frame, outside any owner.
export function Demo() {
  const [mode, setMode] = createSignal(true);
  const [busy, setBusy] = createSignal(true);
  const locked = () => false;
  let presses = 0;
  const press = () => presses++;
  const nothing = () => {};
  const idle = (): ButtonMutation => ({ status: () => "idle", settledAt: () => null, error: () => null });
  const first = idle();
  const second = idle();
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
      <Button mutation={mode() ? first : second} onClick={press}>
        Speichern
      </Button>
      <Menu label="Mehr" disabled={mode() ? locked() : busy()} items={[{ label: "Kopieren", onClick: press }]} />
      <div class="k2-pane" style={{ position: "relative", height: "200px" }}>
        <SelectionBar
          count={mode() ? 2 : 3}
          failure={mode() ? undefined : undefined}
          actions={[{ label: "Löschen", icon: "trash", onClick: press }]}
          onClear={press}
        />
      </div>
    </div>
  );
}
