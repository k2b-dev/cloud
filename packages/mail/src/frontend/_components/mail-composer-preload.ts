/**
 * Loads the composer and its editor before the first New message or reply needs them: when the mailbox is idle after
 * hydration, and when a compose starts, beside its draft requests. A failed load stays silent here; opening the
 * composer loads again and shows its own error with Retry.
 */
export const preloadMailComposer = (): void => {
  void Promise.all([import("./MailComposer"), import("./MailComposerEditor").then((editor) => editor.preloadMailComposerEditor())]).catch(
    () => undefined,
  );
};

/** A main-thread task that runs this much later than planned means the browser is still busy. */
const BUSY_MS = 10;
const PROBE_MS = 50;

/**
 * Preloads the composer once the page has drawn its loaded state and the browser is idle, at the latest `timeout` ms
 * after that: the page's load event, its fonts, two frames, then an idle callback. WebKit has no idle callback, and a
 * fixed timer there ran in the middle of the boot's work; it waits instead until two short timers in a row run on
 * time. Returns the cancel.
 */
export const preloadMailComposerWhenIdle = (timeout = 2000): (() => void) => {
  let cancelled = false;
  let cancelStep = () => {};
  const idle = () => {
    if (cancelled) return;
    if (typeof requestIdleCallback === "function") {
      const id = requestIdleCallback(preloadMailComposer, { timeout });
      cancelStep = () => cancelIdleCallback(id);
      return;
    }
    const until = performance.now() + timeout;
    let calm = 0;
    const probe = () => {
      const planned = performance.now() + PROBE_MS;
      const timer = setTimeout(() => {
        const now = performance.now();
        calm = now - planned < BUSY_MS ? calm + 1 : 0;
        if (calm >= 2 || now >= until) preloadMailComposer();
        else probe();
      }, PROBE_MS);
      cancelStep = () => clearTimeout(timer);
    };
    probe();
  };
  const drawn = () => {
    if (cancelled) return;
    // a document without a font set (a DOM without layout, as in tests) has no fonts to wait for
    const fonts = "fonts" in document ? document.fonts.ready : Promise.resolve();
    void fonts.then(() => {
      if (cancelled) return;
      const frame = requestAnimationFrame(() => {
        const next = requestAnimationFrame(idle);
        cancelStep = () => cancelAnimationFrame(next);
      });
      cancelStep = () => cancelAnimationFrame(frame);
    });
  };
  if (document.readyState === "complete") drawn();
  else {
    window.addEventListener("load", drawn, { once: true });
    cancelStep = () => window.removeEventListener("load", drawn);
  }
  return () => {
    cancelled = true;
    cancelStep();
  };
};
