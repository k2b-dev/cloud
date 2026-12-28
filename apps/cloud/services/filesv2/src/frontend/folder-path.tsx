import { For } from "solid-js";

/**
 * A folder's path on one line that gives way at its start, so its last folder stays readable; the tooltip has the whole.
 * The box runs from the right and so cuts at the left. The path inside keeps its order from the left, each name on its
 * own, so names in Arabic or Hebrew do not turn the slashes around.
 */
export const folderPath = (names: readonly string[]) => (
  <span
    title={names.join(" / ")}
    style={{
      display: "block",
      overflow: "hidden",
      "white-space": "nowrap",
      "text-overflow": "ellipsis",
      direction: "rtl",
      "text-align": "left",
    }}
  >
    <span dir="ltr">
      <For each={names}>
        {(name, at) => (
          <>
            {at() > 0 ? " / " : ""}
            <bdi>{name}</bdi>
          </>
        )}
      </For>
    </span>
  </span>
);
