import { createSignal, onCleanup } from "solid-js";
import { Board, Button, ColorInput, Dialog, ErrorScreen, Text, Workspace } from "../src/v2";

/** How often each slot's component was made, on the server or in the browser: once is right (#5378's class). */
export const built: Record<string, number> = {};
/** Which slot components are there now: made and not yet cleaned up. */
export const alive: Record<string, number> = {};

/** A real component in a slot: it counts its making and its cleanup and draws one mark the test finds. */
const Probe = (props: { name: string }) => {
  const name = props.name;
  built[name] = (built[name] ?? 0) + 1;
  alive[name] = (alive[name] ?? 0) + 1;
  onCleanup(() => {
    alive[name] = alive[name]! - 1;
    if (alive[name] === 0) delete alive[name];
  });
  return (
    <span data-slot-probe={name}>
      <Text>{name}</Text>
    </span>
  );
};

export type SlotName = "board" | "color" | "error" | "dialog";

/** Whether the dialog is open (closed on the server) and which of two statuses it shows. */
export const [dialogOpen, setDialogOpen] = createSignal(false);
export const [dialogStatus, setDialogStatus] = createSignal<"a" | "b">("a");

/**
 * One slot that a presence check and its content both read (src/v2/slot-once.browser.test.ts), holding a component:
 * `Board foot`, `ColorInput preview`, `ErrorScreen foot` or `Dialog status`. The dialog starts closed.
 */
export const Fixture = (props: { only: SlotName }) => (
  <Workspace>
    {props.only === "board" ? (
      <Board label="Kacheln" tiles={[{ id: "a", size: "small" as const, title: "Heute", icon: "sun" }]} foot={<Probe name="board" />}>
        {() => <Text>Kachel</Text>}
      </Board>
    ) : props.only === "color" ? (
      <ColorInput label="Farbe" value="#0e7490" preview={<Probe name="color" />} />
    ) : props.only === "error" ? (
      <ErrorScreen
        code="404"
        title="Nicht gefunden"
        text="Die Seite gibt es nicht."
        actions={<Button>Zur Übersicht</Button>}
        foot={<Probe name="error" />}
      />
    ) : (
      <Dialog
        title="Einlieferung"
        open={dialogOpen()}
        onOpenChange={setDialogOpen}
        foot={<Button>Fertig</Button>}
        status={dialogStatus() === "a" ? <Probe name="dialog-a" /> : <Probe name="dialog-b" />}
      >
        <Text>Inhalt</Text>
      </Dialog>
    )}
  </Workspace>
);
