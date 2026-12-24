import { createComponent, createContext, createRenderEffect, createSignal, type JSX, onCleanup, untrack, useContext } from "solid-js";

/** What a typed field offers the `createTypedFields` around it. */
type TypedField = {
  /** The text input. */
  input: () => HTMLInputElement | undefined;
  /** Reads text that is still being typed, as leaving the field does, and refused text that a moved limit may allow. */
  settle: () => void;
  /** The page asked: says why the field refuses its text, or takes such words away. A field that always says it leaves this out. */
  say?: (refused: boolean) => void;
  /** Whether a save may take the field, when that is more than the page hears about its text: a part may be missing. */
  accepts?: () => boolean;
  /** Whether the field shows something the page has not heard: refused text, a part without the other, or text in the making. */
  pending: () => boolean;
};

/**
 * What a field still holds while it hands text over: `now` runs what applies it and hears the page's answer. A field that
 * was pending stays so until the page has the value, or a bar of unsaved changes would leave and come again under the
 * pointer that is pressing it.
 */
export const createHandover = (pending: () => boolean) => {
  const [handing, setHanding] = createSignal(false);
  return {
    pending: () => handing() || pending(),
    now: (apply: () => void) => {
      const nested = untrack(handing);
      setHanding(nested || untrack(pending));
      try {
        apply();
      } finally {
        setHanding(nested);
      }
    },
  };
};

const TypedFieldsContext = createContext<(field: TypedField & { accepts: () => boolean }) => void>();

/**
 * Tells the page about text a field did not apply. `accepts` is true while the field holds no such text. The page hears
 * `false` when that ends and `true` when it holds again, also when the field goes away: nobody can correct it then.
 * With `field` the field also answers the `createTypedFields` around it.
 */
export const reportValidity = (accepts: () => boolean, listener: () => ((valid: boolean) => void) | undefined, field?: TypedField) => {
  let told = true;
  const tell = (valid: boolean) => {
    if (valid === told) return;
    told = valid;
    untrack(() => listener()?.(valid));
  };
  if (field) useContext(TypedFieldsContext)?.({ accepts, ...field });
  createRenderEffect(() => tell(accepts()));
  onCleanup(() => {
    // The page may read what went away with the field, such as the entry of a `Show`, and that throws. The error is still
    // reported, but it must not stop Solid from taking the field off the page.
    try {
      tell(true);
    } catch (error) {
      queueMicrotask(() => {
        throw error;
      });
    }
  });
};

export type TypedFields = {
  /** Around the fields the button saves, at any depth. It adds no element. `name` is for `pending`. */
  Fields: (props: { name?: string; children: JSX.Element }) => JSX.Element;
  /**
   * Call it first when the button is pressed. `true`: every field holds what it shows. `false`: a field refused its text;
   * each such field says why, the first one has the focus, and nothing may be saved.
   */
  check: () => boolean;
  /**
   * Whether a field shows text the page has not got: it refuses the text, a day has no time or a time no day, or someone
   * is still typing. Count it as an unsaved change and ask before leaving, or the text is lost without a word. With
   * `name` it speaks only of the `Fields` with that name, so a field whose value changed too counts once.
   */
  pending: (name?: string) => boolean;
};

/**
 * Typed dates and times that a button outside a `<form>` saves. A field keeps its last value while it refuses its text,
 * so the button would save a date that nobody sees. A `<form>` stops by itself.
 */
export const createTypedFields = (): TypedFields => {
  type Added = TypedField & { accepts: () => boolean; name?: string };
  const [added, setAdded] = createSignal<readonly Added[]>([]);
  const add = (field: Added) => {
    setAdded((current) => [...current, field]);
    onCleanup(() => setAdded((current) => current.filter((other) => other !== field)));
  };
  return {
    Fields: (props) =>
      createComponent(TypedFieldsContext.Provider, {
        value: (field) => add({ ...field, name: props.name }),
        get children() {
          return props.children;
        },
      }),
    check: () => {
      for (const field of untrack(added)) field.settle();
      const fields = untrack(added);
      const refused = fields.filter((field) => !field.accepts());
      // a field can come to the page later than one below it
      const [first] = refused
        .flatMap((field) => field.input() ?? [])
        .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
      first?.focus();
      for (const field of fields) field.say?.(refused.includes(field));
      return refused.length === 0;
    },
    pending: (name) => added().some((field) => (name === undefined || field.name === name) && field.pending()),
  };
};
