import type { JSX } from "solid-js";

// The translator places one interactive word group. Everything else stays ordinary escaped text.
export const StateSentence = (props: { text: string; children: JSX.Element }) => {
  const marker = "{action}";
  // A quoted title before the action can itself contain the literal "{action}".
  const offset = () => props.text.lastIndexOf(marker);
  return (
    <>
      {offset() < 0 ? `${props.text} ` : props.text.slice(0, offset())}
      {props.children}
      {offset() < 0 ? "" : props.text.slice(offset() + marker.length)}
    </>
  );
};
