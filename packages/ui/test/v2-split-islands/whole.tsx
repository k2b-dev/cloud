import { For } from "solid-js";
import { Pane, type WidthPersistence } from "../../src/v2";
import { Column, type ColumnProps } from "./column";

export type WholeProps = { persist?: WidthPersistence; columns: readonly ColumnProps[] };

/** The same split inside one island: what a split of islands has to match. */
export const Whole = (props: WholeProps) => (
  <Pane.Split persist={props.persist}>
    <For each={props.columns}>{(column) => <Column {...column} />}</For>
  </Pane.Split>
);
