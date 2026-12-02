const callbacks = new Set<() => (() => void) | undefined>();
let listening = false;

/** Register only mounted browser owners; disposal releases their callback. */
export const onPageRestore = (callback: () => (() => void) | undefined): (() => void) => {
  if (typeof window === "undefined") return () => {};
  if (!listening) {
    window.addEventListener("pageshow", (event) => {
      if (!event.persisted) return;
      // Capture the frozen work before an abort handler can start new work in
      // another owner. One owner's consumer error must not strand the others.
      const restores = [...callbacks].map((snapshot) => snapshot());
      for (const restore of restores) {
        try {
          restore?.();
        } catch (error) {
          globalThis.reportError(error);
        }
      }
    });
    listening = true;
  }
  callbacks.add(callback);
  return () => {
    callbacks.delete(callback);
  };
};
