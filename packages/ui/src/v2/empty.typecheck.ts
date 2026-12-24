import type { EmptyProps } from "./states";

// An empty state names its situation with `illustration`. The `icon` it once took drew nothing and only guessed a
// motif, so the types refuse it on `Empty` itself and in the `empty` of a table or a board.

// what a state takes: its words alone, which show the motif `welcome`, or another motif as `illustration`
export const fine: readonly EmptyProps[] = [
  { text: "Your first invoice appears here." },
  { title: "No invoices yet", text: "Your first invoice appears here.", illustration: undefined, tone: "bad" },
];

export const withIcon: EmptyProps = {
  text: "Your first invoice appears here.",
  // @ts-expect-error an empty state has no icon: name the situation with `illustration`
  icon: "receipt",
};
