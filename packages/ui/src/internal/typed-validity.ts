import { createRenderEffect, onCleanup, untrack } from "solid-js";

/**
 * Tells the page about text a field did not apply. `accepts` is true while the field holds no such text. The page hears
 * `false` when that ends and `true` when it holds again, also when the field goes away: nobody can correct it then.
 */
export const reportValidity = (accepts: () => boolean, listener: () => ((valid: boolean) => void) | undefined) => {
  let told = true;
  const tell = (valid: boolean) => {
    if (valid === told) return;
    told = valid;
    untrack(() => listener()?.(valid));
  };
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
