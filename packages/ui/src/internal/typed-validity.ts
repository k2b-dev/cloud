import { createComponent, createContext, createRenderEffect, type JSX, onCleanup, untrack, useContext } from "solid-js";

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
  /** Around the fields the button saves, at any depth. It adds no element. */
  Fields: (props: { children: JSX.Element }) => JSX.Element;
  /**
   * Call it first when the button is pressed. `true`: every field holds what it shows. `false`: a field refused its text;
   * each such field says why, the first one has the focus, and nothing may be saved.
   */
  check: () => boolean;
};

/**
 * Typed dates and times that a button outside a `<form>` saves. A field keeps its last value while it refuses its text,
 * so the button would save a date that nobody sees. A `<form>` stops by itself.
 */
export const createTypedFields = (): TypedFields => {
  const fields = new Set<TypedField & { accepts: () => boolean }>();
  const add = (field: TypedField & { accepts: () => boolean }) => {
    fields.add(field);
    onCleanup(() => fields.delete(field));
  };
  return {
    Fields: (props) =>
      createComponent(TypedFieldsContext.Provider, {
        value: add,
        get children() {
          return props.children;
        },
      }),
    check: () => {
      for (const field of [...fields]) field.settle();
      const refused = [...fields].filter((field) => !field.accepts());
      // a field can come to the page later than one below it
      const [first] = refused
        .flatMap((field) => field.input() ?? [])
        .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
      first?.focus();
      for (const field of fields) field.say?.(refused.includes(field));
      return refused.length === 0;
    },
  };
};
