import type { JSX } from "solid-js";

/**
 * A data colour for the board's port markup (spaces-v2-mockup v7, frame "kanban"): a status's dot, a tag's dot, a
 * wormhole's strip. The colour belongs to the data, so no stylesheet can hold it; it stands here as the variable
 * `--sp-c`, which board.port.css reads, on a box that takes no room of its own (`display: contents`).
 *
 * k2b-ui gap: a port has no way to carry a data colour without `style`; v2 gives one only to its own parts (`Mark`,
 * `Chip tag`, a menu entry's `color`). This file therefore imports nothing of v2, as the list's port does for its Space
 * colour.
 */
export const Tinted = (props: { color: string | null | undefined; children: JSX.Element }) => (
  <span class="sp-tint" data-port="" style={props.color ? { "--sp-c": props.color } : undefined}>
    {props.children}
  </span>
);
