import { type JSX, Show } from "solid-js";

/** A value in two parts of one line: `at` is where the second one begins, which gives way last. */
const Halves = (props: { text: string; at: number }): JSX.Element => (
  // `dir="auto"`: an address or a file name keeps its own order also in a page of the other direction
  <span class="k2-ends" title={props.text} dir="auto">
    {/* the two parts are boxes, which assistive technology would read with a space between: it reads the whole */}
    <span class="k2-ends-start" data-start="" aria-hidden="true">
      {props.text.slice(0, props.at)}
    </span>
    <span class="k2-ends-end" data-end="" aria-hidden="true">
      {props.text.slice(props.at)}
    </span>
    <span class="k2-hidden-text">{props.text}</span>
  </span>
);

/**
 * A value in one line that keeps what tells it apart: an address like `Anna Berg <anna@werkstatt.example>` shows its
 * start and its domain, and gives way in its middle (`Anna Be…@werkstatt.example>`); any other value gives way at its
 * end. The whole value is its hint, and its words stay whole for assistive technology.
 */
export const Ends = (props: { text: string }) => {
  const at = () => props.text.lastIndexOf("@");
  return (
    <Show when={at() > 0} fallback={props.text}>
      <Halves text={props.text} at={at()} />
    </Show>
  );
};

/** Where the end of a file name begins that stays readable: up to three letters before the extension, never inside a character. */
const endOf = (name: string): number => {
  const dot = name.lastIndexOf(".");
  // a name without an extension, one that is only an extension, and an "extension" too long to be one
  if (dot <= 0 || dot === name.length - 1 || name.length - dot > 12) return -1;
  const letters = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(name.slice(0, dot))];
  const from = letters.at(-3)?.index ?? 0;
  // a space at the start of the second part would be lost
  return /\s/.test(name.charAt(from)) ? from + 1 : from;
};

/**
 * The name of a file or folder in one line, such as in the first column of a `Table`: without room it gives way in its
 * middle and keeps its extension (`Protocol of the me…ing.docx`), because the extension says what the file is. A name
 * without an extension gives way at its end. Assistive technology reads the whole name, and it is the hint.
 */
export const FileName = (props: { name: string }) => (
  <Show
    when={endOf(props.name) > 0}
    fallback={
      <span title={props.name} dir="auto">
        {props.name}
      </span>
    }
  >
    <Halves text={props.name} at={endOf(props.name)} />
  </Show>
);
