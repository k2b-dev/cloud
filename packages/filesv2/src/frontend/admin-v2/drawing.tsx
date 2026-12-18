import type { JSX } from "solid-js";

// The drawing parts of the Files administration: plain markup that the screens place inside their Canvas, styled by
// styles/admin.port.css. They take no @k2b/ui parts, so a screen hands those in as children or slots.

/** A state as a dot and a word: good is neutral, only problems carry colour. */
export const State = (props: { tone: "quiet" | "warn" | "bad" | "run"; children: JSX.Element }) => (
  <span class="fa-state" data-tone={props.tone}>
    {props.children}
  </span>
);
