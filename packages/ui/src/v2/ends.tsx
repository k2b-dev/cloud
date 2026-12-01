import { Show } from "solid-js";

/**
 * A value in one line that keeps what tells it apart: an address like `Anna Berg <anna@werkstatt.example>` shows its
 * start and its domain, and gives way in its middle (`Anna Be…@werkstatt.example>`); any other value gives way at its
 * end. The whole value is its hint, and its words stay whole for assistive technology.
 */
export const Ends = (props: { text: string }) => {
  const at = () => props.text.lastIndexOf("@");
  return (
    <Show when={at() > 0} fallback={props.text}>
      {/* `dir="auto"`: an address keeps its own order (name, then domain) also in a right-to-left page */}
      <span class="k2-ends" title={props.text} dir="auto">
        {/* the two parts are boxes, which assistive technology would read with a space between: it reads the whole */}
        <span class="k2-ends-start" data-start="" aria-hidden="true">
          {props.text.slice(0, at())}
        </span>
        <span class="k2-ends-end" data-end="" aria-hidden="true">
          {props.text.slice(at())}
        </span>
        <span class="k2-hidden-text">{props.text}</span>
      </span>
    </Show>
  );
};
