import type { JSX } from "solid-js";

// The translator places one interactive word group. Everything else stays ordinary escaped text.
export const StateSentence = (props: { text: string; children: JSX.Element }) => {
  // The words before the last "{action}" (a quoted title can itself contain one), the mark after it, and the rest. A line
  // may break beside a button, so a comma after it could start the next one: it stays with the words.
  const part = (index: number) => (/(.*)\{action\}(\p{P}*)(.*)/su.exec(props.text) ?? [0, `${props.text} `])[index];
  return (
    <>
      {part(1)}
      <span class="k2-state-way">
        {props.children}
        {part(2)}
      </span>
      {part(3)}
    </>
  );
};
