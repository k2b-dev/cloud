import { replaceUrl } from "@k2b/ssr/nav";
import { createEffect, createSignal, on, onCleanup, onMount } from "solid-js";
import { createStore } from "solid-js/store";
import { showcases } from "./components";
import { Live } from "./Live";
import { type Chosen, readChoice, retryChoice, writeChoice } from "./values";

declare global {
  interface Window {
    HTMLElement: typeof HTMLElement;
    /** Called by the page around the preview after a reader changed an option. */
    showcaseChanged?: () => void;
  }
}

/** `Dialog` and `SearchDialog` as they stand in the page. */
const openDialog = ".k2-dialog, .k2-search-dialog";

/** After the last keystroke or click, a component that opens by itself opens again. */
const OPEN_AFTER_MS = 140;

/** The longest wait for a component that loads its behaviour on the first use. */
const LOADED_WITHIN_MS = 5000;

/** What a reader does in the preview itself. */
const USES = ["pointerdown", "keydown", "click"];

/** Ends the quiet that still holds. */
let loudAgain: (() => void) | undefined;

/**
 * Opens or closes a component without taking the focus: it stays with the reader, who may be typing in an option. A
 * component that loads its behaviour on the first use focuses itself only then, on a slow machine long after it opened.
 * So nothing in here focuses itself until the reader uses the preview.
 */
const quietly = (act: () => void, done: () => boolean) => {
  loudAgain?.();
  const { focus } = HTMLElement.prototype;
  const page = window.parent === window ? undefined : window.parent.document;
  const focused = page?.activeElement;
  const until = performance.now() + LOADED_WITHIN_MS;
  let timer: ReturnType<typeof setTimeout>;
  // the presses `act` makes are not trusted
  const used = (event: Event) => {
    if (event.isTrusted) loudAgain?.();
  };
  loudAgain = () => {
    clearTimeout(timer);
    HTMLElement.prototype.focus = focus;
    for (const type of USES) window.removeEventListener(type, used, true);
    loudAgain = undefined;
  };
  const giveBack = () => {
    // The browser itself moves the focus into a dialog. It goes back to the page and is not just dropped: a list closes
    // when its field loses the focus within this window, and stays open when another window takes it.
    if (!page || document.activeElement === document.body || focused?.tagName === "IFRAME") return;
    if (focused instanceof window.parent.HTMLElement && focused !== page.body) focused.focus({ preventScroll: true });
    else window.parent.focus();
  };
  const wait = () => {
    timer = done() || performance.now() > until ? setTimeout(giveBack, 100) : setTimeout(wait, 20);
  };
  HTMLElement.prototype.focus = () => {};
  for (const type of USES) window.addEventListener(type, used, true);
  act();
  wait();
};

/**
 * One example in a window of its own, so its phone layout and its dialogs are the real ones. The frame around it carries
 * the chosen values in `data-values`; opened by itself, the page shows what its address says.
 */
export default function Stage(props: { slug: string; values: Chosen }) {
  const [values, setValues] = createStore({ ...props.values });
  const [changes, setChanges] = createSignal(0);
  const item = showcases[props.slug]!;
  const opens = item.opens;
  const retry = () => {
    // Inside the article the parent owns the options, the code and the address.
    const frame = window.frameElement;
    if (frame?.hasAttribute("data-values")) {
      frame.dispatchEvent(new Event("showcase-retry"));
      return;
    }
    const { variant } = readChoice(item, new URLSearchParams(location.search));
    const next = retryChoice(item, variant, values);
    setValues(next.values);
    replaceUrl(`${location.pathname}${writeChoice(item, next.variant, next.values)}${location.hash}`);
  };
  let host!: HTMLElement;
  onMount(() => {
    const read = () => {
      const text = (window.frameElement as HTMLElement | null)?.dataset.values;
      if (!text) return;
      setValues(JSON.parse(text));
      setChanges((count) => count + 1);
    };
    window.showcaseChanged = read;
    read();
    // Links and forms belong to an invented app; the preview stays where it is.
    const stay = (event: Event) => {
      if (event.type === "submit" || (event.target instanceof Element && event.target.closest("a[href]"))) event.preventDefault();
    };
    document.addEventListener("click", stay);
    document.addEventListener("submit", stay);
    onCleanup(() => {
      document.removeEventListener("click", stay);
      document.removeEventListener("submit", stay);
    });
    if (!opens) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Asked anew each time: the loaded behaviour puts its own field or button in the place of the first one.
    const fieldNow = () => host.querySelector<HTMLInputElement>("input[role=combobox]:not(:disabled)");
    const triggerNow = () =>
      host.querySelector<HTMLElement>("button[aria-haspopup],button[aria-expanded]") ?? host.querySelector<HTMLElement>("button");
    const expanded = (element: Element | null) => element?.getAttribute("aria-expanded") === "true";
    const open = () => {
      const field = fieldNow();
      if (field) {
        const wanted = values.open === true;
        const isOpen = expanded(field);
        if (isOpen === wanted) return;
        quietly(
          () => {
            // A field that searches opens with a letter, any other one with a press. Escape closes the list again.
            if (isOpen) field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
            else if (!field.closest("[data-searched]")) field.click();
            else {
              field.value = "a";
              field.dispatchEvent(new InputEvent("input", { bubbles: true }));
            }
          },
          () => expanded(fieldNow()) === wanted,
        );
        return;
      }
      const wanted = opens === true || values.open === true;
      const isOpen = () => (opens === true ? !!document.querySelector(openDialog) : expanded(triggerNow()));
      const trigger = triggerNow();
      if (!trigger || isOpen() === wanted) return;
      quietly(
        () => trigger.click(),
        () => isOpen() === wanted,
      );
    };
    createEffect(
      on(changes, () => {
        clearTimeout(timer);
        timer = setTimeout(open, OPEN_AFTER_MS);
      }),
    );
    onCleanup(() => {
      clearTimeout(timer);
      loudAgain?.();
    });
  });
  return (
    <main class="k2-ui ui-stage" ref={host}>
      <Live slug={props.slug} values={values} onRetry={retry} />
    </main>
  );
}
