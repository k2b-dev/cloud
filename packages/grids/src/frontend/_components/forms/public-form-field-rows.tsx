import { Field } from "@k2b/ui/v2";
import { For, type JSX } from "solid-js";
import { PublicFieldGrid } from "./public-form-parts";

/** Adjacent compact questions share the primitive's label, control and message tracks. */
export function PublicFieldRows<T extends { width?: string }>(props: {
  entries: T[];
  pairable: (entry: T) => boolean;
  children: (entry: T) => JSX.Element;
}) {
  const rows: T[][] = [];
  for (const entry of props.entries) {
    const last = rows.at(-1);
    const previous = last?.[0];
    if (
      entry.width === "compact" &&
      props.pairable(entry) &&
      last?.length === 1 &&
      previous?.width === "compact" &&
      props.pairable(previous)
    )
      last.push(entry);
    else rows.push([entry]);
  }
  return (
    <PublicFieldGrid>
      <For each={rows}>
        {(row) =>
          row.length === 2 ? (
            <Field.Row>
              <For each={row}>{props.children}</For>
            </Field.Row>
          ) : (
            <For each={row}>{props.children}</For>
          )
        }
      </For>
    </PublicFieldGrid>
  );
}
