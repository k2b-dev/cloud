import type { JSX } from "solid-js";

// The translator places one interactive word group. Everything else stays ordinary escaped text.
export const StateSentence = (props: { text: string; children: JSX.Element }) => {
  const marker = "{action}";
  // A quoted title before the action can itself contain the literal "{action}".
  const offset = () => props.text.lastIndexOf(marker);
  const after = () => (offset() < 0 ? "" : props.text.slice(offset() + marker.length));
  // A line may break beside a button, so the comma after it could start the next one: it stays with the words.
  const mark = () => after().match(/^[,.;:!?)]+/)?.[0] ?? "";
  return (
    <>
      {offset() < 0 ? `${props.text} ` : props.text.slice(0, offset())}
      <span class="k2-state-way">
        {props.children}
        {mark()}
      </span>
      {after().slice(mark().length)}
    </>
  );
};
