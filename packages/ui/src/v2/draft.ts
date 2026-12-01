import { type Accessor, createSignal } from "solid-js";

/**
 * Two values of a form are the same when they hold the same content: numbers, words and flags as such, a date by
 * its time, a list item by item, a plain object field by field. A list or an object made anew with the same content
 * is no change.
 */
export const sameValue = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, index) => sameValue(item, b[index]));
  const plain = (value: unknown): value is object =>
    typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;
  if (!plain(a) || !plain(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameValue(Reflect.get(a, key), Reflect.get(b, key)))
  );
};

/** The values of a form against the values it started from, as `createDraft` makes them. */
export type Draft<T extends object> = {
  /** What the form shows now. */
  value: Accessor<T>;
  /** What is stored: the values the form started from, or those of the last save. */
  stored: Accessor<T>;
  /** Sets one field. */
  set: <K extends keyof T>(key: K, value: T[K]) => void;
  /** Whether a field differs from its stored value, such as to mark it. */
  changed: (key: keyof T) => boolean;
  /** How many fields differ from their stored values: the count of the `UnsavedBar`. */
  changes: Accessor<number>;
  /** Whether any field differs from its stored value. */
  dirty: Accessor<boolean>;
  /** Back to the stored values. */
  discard: () => void;
  /**
   * After a save: `stored` is what is stored now. A field that still shows what was `sent` takes the stored value;
   * a field changed while the save ran keeps the change. `sent` is what the form showed when the save began, by
   * default what it shows now.
   */
  saved: (stored: T, sent?: T) => void;
};

/**
 * A form's values against what is stored, for a settings form that saves with the `UnsavedBar`: the form reads
 * `value()` and calls `set` from its controls, and the bar counts `changes()`. It compares each field with its stored
 * value (`sameValue`), so changing a field back is no change. It lives with the form's island; no store is shared.
 */
export const createDraft = <T extends object>(initial: T): Draft<T> => {
  const [stored, setStored] = createSignal<T>(initial);
  const [value, setValue] = createSignal<T>(initial);
  const differs = (key: PropertyKey) => !sameValue(Reflect.get(value(), key), Reflect.get(stored(), key));
  // counted where it is read, also on the server, which computes a memo once and never again
  const changes = () => [...new Set([...Object.keys(value()), ...Object.keys(stored())])].filter(differs).length;
  return {
    value,
    stored,
    set: (key, next) => setValue((current) => ({ ...current, [key]: next })),
    changed: (key) => differs(key),
    changes,
    dirty: () => changes() > 0,
    discard: () => setValue(() => stored()),
    saved: (next, sent = value()) => {
      const now = value();
      const merged = { ...now };
      for (const key of Object.keys(next)) {
        if (sameValue(Reflect.get(now, key), Reflect.get(sent, key))) Reflect.set(merged, key, Reflect.get(next, key));
      }
      setStored(() => next);
      setValue(() => merged);
    },
  };
};
