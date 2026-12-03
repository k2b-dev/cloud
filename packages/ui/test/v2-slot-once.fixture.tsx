import { createSignal } from "solid-js";
import { Board, Button, ColorInput, Dialog, ErrorScreen, Text, Workspace } from "../src/v2";

/** How often each slot's component was made, on the server or in the browser: once is right (#5378's class). */
export const built: Record<string, number> = {};

/** A real component in a slot: it counts its making and draws one mark the test finds. */
const Probe = (props: { name: string }) => {
  built[props.name] = (built[props.name] ?? 0) + 1;
  return (
    <span data-slot-probe={props.name}>
      <Text>{props.name}</Text>
    </span>
  );
};

export type SlotName = "board" | "color" | "error" | "dialog";

/**
 * One slot that a presence check and its content both read (src/v2/slot-once.browser.test.ts), holding a component:
 * `Board foot`, `ColorInput preview`, `ErrorScreen foot` or `Dialog status`. The dialog opens in the browser only.
 */
export const Fixture = (props: { only: SlotName; dialog?: boolean }) => {
  const [open] = createSignal(props.dialog === true);
  return (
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
        <Dialog title="Einlieferung" open={open()} onOpenChange={() => {}} foot={<Button>Fertig</Button>} status={<Probe name="dialog" />}>
          <Text>Inhalt</Text>
        </Dialog>
      )}
    </Workspace>
  );
};
