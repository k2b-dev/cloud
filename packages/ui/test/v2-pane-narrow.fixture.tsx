import { Pane, Text, type WidthPersistence, Workspace } from "../src/v2";

export type NarrowSnapshot = { split: WidthPersistence; end: boolean };

/** A list beside an open record; `end`: the column with the width stands after the flexible one. */
export const Fixture = (props: NarrowSnapshot) => {
  const list = () => (
    <Pane label="Personen" persistIndex={0} width={{ min: 300, default: 432, narrow: 340 }}>
      <Text>Ada Renz</Text>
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
        {props.end ? list() : record()}
      </Pane.Split>
    </Workspace>
  );
};
