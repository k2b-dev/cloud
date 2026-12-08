import { createSignal, Show } from "solid-js";
import { Pane, Text, type WidthPersistence, Workspace } from "../src/v2";

export type NarrowSnapshot = { split: WidthPersistence; end: boolean };

/** A list beside an open record; `end`: the column with the width stands after the flexible one. */
export const Fixture = (props: NarrowSnapshot) => {
  const [inserted, setInserted] = createSignal(false);
  const list = () => (
    <Pane label="Personen" persistIndex={0} width={{ min: 300, default: 432, narrow: 340 }}>
      <Text>Ada Renz</Text>
      <button type="button" onClick={() => setInserted(true)}>
        Insert pane
      </button>
    </Pane>
  );
  const record = () => (
    <Pane label="Ada Renz">
      <Text>ada@example.org</Text>
    </Pane>
  );
  return (
    <Workspace>
      <Pane.Split persist={props.split}>
        {props.end ? record() : list()}
        <Show when={inserted()}>
          <Pane label="Inserted" width={{ min: 300, default: 380, narrow: 320 }}>
            <Text>Inserted pane</Text>
          </Pane>
        </Show>
        {props.end ? list() : record()}
      </Pane.Split>
    </Workspace>
  );
};
