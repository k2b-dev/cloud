/**
 * What a row carries while the pointer drags it (`Row drag`), for the places that take it (`Nav` item `drop`). One page
 * drags one thing at a time, so one value is enough; it is set when the drag starts and cleared when it ends. While it
 * is carried, the page says so (`data-k2-carrying` on the root), so a place's parts take no drag events of their own:
 * moving from a place onto its name would leave the place.
 */
let carried: { data: unknown } | undefined;

/** Starts carrying a row's data, or ends it with `undefined`. */
export const carry = (data?: unknown) => {
  carried = data === undefined ? undefined : { data };
  document.documentElement.toggleAttribute("data-k2-carrying", carried !== undefined);
};

/** What is carried now, if anything. */
export const carrying = () => carried;
