import type { JSX } from "solid-js";
import type { Value } from "./code/template";

/**
 * One example file per component stands in `components/`. It says which props a reader can change, names the variants
 * worth seeing and writes the component once. The controls, the tiles, the preview and the code all come from it.
 *
 * ```tsx
 * export default showcase(Button, {
 *   lead: "Starts an action or leads to another page.",
 *   start: { text: "Save", variant: "primary", busy: false },
 *   options: ["text", "variant", "busy"],
 *   variants: { Primary: {}, Busy: { busy: true } },
 *   example: (p) => <Button variant={p.variant} busy={p.busy}>{p.text}</Button>,
 * });
 * ```
 */

type At<P, K> = P extends unknown ? (K extends keyof P ? P[K] : never) : never;
type Wide<T> = T extends string ? string : T extends number ? number : boolean;
/** An option named like a prop has the type of that prop; any other keeps the type of its start value. */
type Choice<P, S, K extends keyof S> = [Extract<At<P, K>, Wide<S[K]>>] extends [never] ? Wide<S[K]> : Extract<At<P, K>, Wide<S[K]>>;
export type Chosen<P, S> = { readonly [K in keyof S]: Choice<P, S, K> };

/** Say more only where the prop's type does not say enough. */
export type OptionSettings<K = string> = {
  name: K;
  label?: string;
  /** The values to choose from, plain or with a label each. A prop that is a union of strings brings its own. */
  values?: Readonly<Record<string, string>> | readonly string[];
  min?: number;
  max?: number;
  step?: number;
};

export type Place = "center" | "field" | "card" | "pane" | "screen";

export type Showcase<P = never, S extends Record<string, Value> = Record<string, Value>> = {
  /** One sentence: what the component is for. How to use it belongs in the topic's Markdown. */
  lead: string;
  /** The first variant. Its values also say what kind of control an option gets. */
  start: S;
  options: readonly (Extract<keyof S, string> | OptionSettings<Extract<keyof S, string>>)[];
  variants: Readonly<Record<string, { readonly [K in keyof S]?: Choice<P, S, K> }>>;
  /** The optional second argument restores the data after the reader presses Try again. */
  example: (p: Chosen<P, S>, retry: () => void) => JSX.Element;
  /** What the component does by itself, where that is not `false` or empty; the code leaves it out. */
  defaults?: { readonly [K in keyof S]?: Choice<P, S, K> };
  /**
   * What stands around the example: nothing but space (`center`), a column as wide as a field or a card, a pane
   * of an app, or the whole window (`screen`) for an example that draws its own `Workspace`.
   */
  place?: Place;
  /** The component takes its styles from `@k2b/ui` itself and needs a `.k2b-ui` around it, not only `.k2-ui`. */
  classic?: true;
  /** Give the example the full width. A `pane` and a `screen` have it already. */
  screen?: boolean;
  /**
   * The example shows a button that opens the component. `true` opens it at once. A label adds an option with that
   * name instead, and a variant opens it with `open: true`.
   */
  opens?: true | string;
  /** The example fetches what it shows after it starts, so its small pictures run too. */
  loads?: true;
  /** Height of the preview in px. */
  height?: number;
};

export type AnyShowcase = Omit<Showcase, "example" | "variants" | "options" | "defaults"> & {
  options: readonly (string | OptionSettings)[];
  variants: Readonly<Record<string, Readonly<Record<string, Value>>>>;
  defaults?: Readonly<Record<string, Value>>;
  example: (p: never, retry: () => void) => JSX.Element;
};

/** The component gives the options their types. */
export const showcase = <P, const S extends Record<string, Value>>(
  _component: (props: P) => JSX.Element,
  settings: Showcase<P, S>,
): AnyShowcase => settings as unknown as AnyShowcase;
