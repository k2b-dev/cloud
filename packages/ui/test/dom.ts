import { Window } from "happy-dom";
import { pendingLoadsKey } from "../src/internal/pending-loads";

export type DomTestHarness = {
  window: Window;
  document: Document;
  root: HTMLElement;
  /** Completes the SDK popup's deferred focus work while its document still exists. */
  settlePopupTimers: () => Promise<void>;
  /** Removes the DOM; with library loads still running, the window stays until they end (or the next harness starts). */
  cleanup: () => Promise<void>;
};

// The library's loads that run while a harness exists, such as the prompt fields a focus preloads
// (src/internal/pending-loads.ts). A chunk that ran without a window stays broken for the rest of the process.
const pendingLoads = new Set<Promise<unknown>>();
Reflect.set(globalThis, pendingLoadsKey, pendingLoads);
/** The teardown of a harness that waits for loads; the next harness finishes it first, and the load runs on in its window. */
let unfinished: (() => void) | undefined;

/** SDK popup timers use global timers, outside Happy DOM's cancellation scope. */
const trackPopupTimers = () => {
  const pending = new Map<ReturnType<typeof setTimeout>, { done: Promise<void>; finish: () => void }>();
  const nativeClear = globalThis.clearTimeout;
  const forget = (timer: ReturnType<typeof setTimeout>) => {
    pending.get(timer)?.finish();
    pending.delete(timer);
  };
  const schedule = new Proxy(globalThis.setTimeout, {
    apply(target, receiver, args: Parameters<typeof setTimeout>) {
      const [callback, delay, ...values] = args;
      // Check the installed SDK call site, including source-mapped .ts paths. Other test timers keep their semantics.
      if (!/\/foundation\/popups\/popup\.[jt]s\b/.test(new Error().stack ?? "")) return Reflect.apply(target, receiver, args);
      let finish = () => {};
      const done = new Promise<void>((resolve) => (finish = resolve));
      const timer = target(() => {
        forget(timer);
        callback(...values);
      }, delay);
      pending.set(timer, { done, finish });
      return timer;
    },
  });
  const cancel = new Proxy(nativeClear, {
    apply(target, receiver, args: Parameters<typeof clearTimeout>) {
      const timer = args[0];
      if (typeof timer === "object" && timer !== null) forget(timer);
      return Reflect.apply(target, receiver, args);
    },
  });
  return {
    setTimeout: schedule,
    clearTimeout: cancel,
    settle: async () => {
      while (pending.size) await Promise.all([...pending.values()].map(({ done }) => done));
    },
    cancelPending: () => {
      const count = pending.size;
      for (const timer of pending.keys()) {
        nativeClear(timer);
        forget(timer);
      }
      return count;
    },
  };
};

const globalBindings = (window: Window): Record<string, unknown> => ({
  window,
  self: window,
  document: window.document,
  navigator: window.navigator,
  location: window.location,
  history: window.history,
  Node: window.Node,
  // Toast announcements collect the visible text with a tree walker.
  NodeFilter: window.NodeFilter,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  HTMLHeadElement: window.HTMLHeadElement,
  // A v2 field asks whether a fieldset around it is disabled, as a browser lets it.
  HTMLFieldSetElement: window.HTMLFieldSetElement,
  // A v2 form control finds its native input by its class (a slider's range input), as in a browser.
  HTMLInputElement: window.HTMLInputElement,
  // Core asks whether a control can be labelled natively (the items of a segmented control are not), as a browser lets it.
  HTMLButtonElement: window.HTMLButtonElement,
  HTMLSelectElement: window.HTMLSelectElement,
  HTMLTextAreaElement: window.HTMLTextAreaElement,
  HTMLMeterElement: window.HTMLMeterElement,
  // `VirtualTableBody` marks the one <tr> a row returns with its place, as in a browser.
  HTMLTableRowElement: window.HTMLTableRowElement,
  HTMLOutputElement: window.HTMLOutputElement,
  HTMLProgressElement: window.HTMLProgressElement,
  SVGElement: window.SVGElement,
  DocumentFragment: window.DocumentFragment,
  ShadowRoot: window.ShadowRoot,
  Event: window.Event,
  CustomEvent: window.CustomEvent,
  MouseEvent: window.MouseEvent,
  KeyboardEvent: window.KeyboardEvent,
  FocusEvent: window.FocusEvent,
  MutationObserver: window.MutationObserver,
  ResizeObserver: window.ResizeObserver,
  getComputedStyle: window.getComputedStyle.bind(window),
  // A browser always has it, and a shared primitive may read it while it renders (a v2 menu or dialog asks whether
  // the window is the phone), so every behavior test gets it as a browser would.
  matchMedia: window.matchMedia.bind(window),
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
});

// A browser marks the finished promise of a cancelled animation as handled (Web Animations: cancel). This DOM rejects
// it unhandled, so a sheet on the phone that stops its move when it opens or closes would fail the test around it.
const handledCancel = new WeakSet<object>();
const handleCancelledAnimations = (window: Window) => {
  const prototype = window.Animation.prototype;
  if (handledCancel.has(prototype)) return;
  handledCancel.add(prototype);
  const cancel = prototype.cancel;
  prototype.cancel = function (this: InstanceType<Window["Animation"]>) {
    this.finished?.catch(() => {});
    cancel.call(this);
  };
};

export function createDomTestHarness(): DomTestHarness {
  unfinished?.();
  // A frame has its own window and document from the start, as in a browser; Happy DOM gives it none by default.
  const window = new Window({ url: "http://localhost/", settings: { enableIframePageLoading: true } });
  handleCancelledAnimations(window);
  const popupTimers = trackPopupTimers();
  const bindings = { ...globalBindings(window), setTimeout: popupTimers.setTimeout, clearTimeout: popupTimers.clearTimeout };
  const previous = new Map<string, PropertyDescriptor | undefined>();
  const globals = globalThis as unknown as Record<string, unknown>;

  for (const [name, value] of Object.entries(bindings)) {
    previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value,
    });
  }

  const root = window.document.createElement("div");
  root.dataset.testRoot = "";
  window.document.body.append(root);

  let torn = false;
  let tornDown = () => {};
  const handedOver = new Promise<void>((resolve) => (tornDown = resolve));
  const teardown = () => {
    if (torn) return;
    torn = true;
    tornDown();
    if (unfinished === teardown) unfinished = undefined;
    // window.close() only closes script-opened windows, not this detached window.
    // Happy DOM cancels its timers synchronously before finishing async teardown.
    void window.happyDOM.close();

    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globals[name];
    }
  };

  let cleaned: Promise<void> | undefined;
  return {
    window,
    document: window.document as unknown as Document,
    root: root as unknown as HTMLElement,
    settlePopupTimers: popupTimers.settle,
    cleanup: () => {
      if (cleaned) return cleaned;
      const pendingPopups = popupTimers.cancelPending();
      if (pendingPopups) {
        root.remove();
        teardown();
        cleaned = Promise.resolve();
        throw new Error(
          `DOM cleanup found ${pendingPopups} pending popup timer(s); dispose the view and await dom.settlePopupTimers() first.`,
        );
      }
      root.remove();
      if (pendingLoads.size === 0) {
        teardown();
        cleaned = Promise.resolve();
        return cleaned;
      }
      unfinished = teardown;
      cleaned = (async () => {
        while (pendingLoads.size > 0 && !torn) await Promise.race([Promise.allSettled([...pendingLoads]), handedOver]);
        teardown();
      })();
      return cleaned;
    },
  };
}
