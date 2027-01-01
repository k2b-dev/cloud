import { createSignal, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import { Bar, Button, Input, Pane, type PaneProps, Row, Text } from "../../src/v2";

// One column of the split in src/v2/split-islands.browser.test.ts: plain in the server's page, in an island or a client
// of its own, or with its neighbours in one island. A test changes what it draws with the event `column`.

/** What a column draws: itself, itself without a width, nothing, a note that is no column, or something before the column. */
export type ColumnState = "column" | "no-width" | "empty" | "loading" | "after-note" | "after-hidden";
export type ColumnProps = {
  label: string;
  width?: PaneProps["width"];
  persistIndex?: number;
  side?: PaneProps["side"];
  state?: ColumnState;
  /** Its status row holds the button that opens the context column beside it. */
  opens?: boolean;
  /** It holds a field after its rows. */
  field?: string;
};
export type ColumnChange = { label: string; state?: ColumnState; again?: boolean };

declare global {
  interface WindowEventMap {
    column: CustomEvent<ColumnChange>;
  }
}

export const Column = (props: ColumnProps) => {
  const [state, setState] = createSignal<ColumnState>(props.state ?? "column");
  // every change of `turn` draws the column anew
  const [turn, setTurn] = createSignal({});
  onMount(() => {
    const change = ({ detail }: CustomEvent<ColumnChange>) => {
      if (detail.label !== props.label) return;
      if (detail.state) setState(detail.state);
      if (detail.again) setTurn({});
    };
    window.addEventListener("column", change);
    onCleanup(() => window.removeEventListener("column", change));
  });
  const column = (width: PaneProps["width"]) => (
    <Pane
      label={props.label}
      width={width}
      persistIndex={props.persistIndex}
      side={props.side}
      status={props.opens ? <Bar end={<Button opensSide>Details</Button>} /> : undefined}
    >
      {Array.from({ length: 4 }, (_, index) => (
        <Row lines={[`${props.label} ${index + 1}`]} />
      ))}
      {props.field && <Input label={props.field} />}
    </Pane>
  );
  return (
    <Show when={turn()} keyed>
      <Switch>
        <Match when={state() === "column"}>{column(props.width)}</Match>
        <Match when={state() === "no-width"}>{column(undefined)}</Match>
        <Match when={state() === "loading"}>
          <Text>Loading</Text>
        </Match>
        <Match when={state() === "after-note"}>
          <span hidden>Note</span>
          {column(props.width)}
        </Match>
        <Match when={state() === "after-hidden"}>
          <div style={{ display: "none" }}>{column({ fixed: 300 })}</div>
          {column(props.width)}
        </Match>
      </Switch>
    </Show>
  );
};
