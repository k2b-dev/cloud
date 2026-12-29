import type { JSX } from "solid-js";

/**
 * The surface of the item dialogs, ported from their approved mockup: the fields of one form on the dialog's text edge.
 * While the item is being saved it rests, and nothing in it can be changed. Styles: `styles/item-form.port.css`.
 */
export const FormBody = (props: { ref: (element: HTMLDivElement) => void; busy: boolean; children: JSX.Element }) => (
  <div class="sp-if" data-port ref={props.ref} inert={props.busy} data-busy={props.busy ? "" : undefined}>
    {props.children}
  </div>
);

/** A topic of the form: its name on the text edge, what belongs to the whole topic at the end of that line. */
export const Topic = (props: { title: string; end?: JSX.Element; children: JSX.Element }) => (
  <section class="sp-if-topic" data-port aria-label={props.title}>
    <div class="sp-if-topic-head">
      <h3>{props.title}</h3>
      {props.end}
    </div>
    {props.children}
  </section>
);

/** Two columns beside each other, on the phone one after the other. `apart`: the pair starts something of its own. */
export const Pair = (props: { apart?: boolean; children: JSX.Element }) => (
  <div class="sp-if-pair" classList={{ "sp-if-apart": props.apart }} data-port>
    {props.children}
  </div>
);

/** What stands at the end of the form on its own, such as the way to all fields. */
export const FormEnd = (props: { children: JSX.Element }) => (
  <div class="sp-if-end" data-port>
    {props.children}
  </div>
);

/**
 * What someone else changed, in the dialog's status: its room is there from the start, so the new text moves nothing.
 * `whole` shows a sentence of the app in full, however many lines it takes; a person's own text can be of any length.
 */
export const ChangedText = (props: { whole?: boolean; children: JSX.Element }) => (
  <div class="sp-if-changed" classList={{ "is-whole": props.whole }} data-port>
    {props.children}
  </div>
);
