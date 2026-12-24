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

/**
 * Opens a component without taking the focus: it stays with the reader, who may be typing in an option, and the open
 * component does not close because the focus moves on.
 */
const quietly = (open: () => void) => {
  const { focus } = HTMLElement.prototype;
  const page = window.parent === window ? undefined : window.parent.document;
  const focused = page?.activeElement;
  HTMLElement.prototype.focus = () => {};
  open();
  setTimeout(() => {
    HTMLElement.prototype.focus = focus;
    // The browser itself moves the focus into a dialog.
    if (!page || document.activeElement === document.body) return;
    (document.activeElement as HTMLElement | null)?.blur();
    if (focused instanceof window.parent.HTMLElement && focused !== page.body && focused.tagName !== "IFRAME")
      focused.focus({ preventScroll: true });
  }, 100);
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
    const open = () => {
      const field = host.querySelector<HTMLInputElement>("input[role=combobox]:not(:disabled)");
      if (field) {
        const isOpen = field.getAttribute("aria-expanded") === "true";
        if (isOpen === (values.open === true)) return;
        // A field that searches opens with a letter, any other one with a press. Escape closes the list again.
        if (isOpen) quietly(() => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
        else if (!field.closest("[data-searched]")) quietly(() => field.click());
        else
          quietly(() => {
            field.focus();
            field.value = "a";
            field.dispatchEvent(new InputEvent("input", { bubbles: true }));
          });
        return;
      }
      const trigger = host.querySelector<HTMLElement>("button[aria-haspopup],button[aria-expanded]") ?? host.querySelector("button");
      const wanted = opens === true || values.open === true;
      const isOpen = opens === true ? !!document.querySelector(openDialog) : trigger?.getAttribute("aria-expanded") === "true";
      if (!trigger || isOpen === wanted) return;
      quietly(() => trigger.click());
    };
    createEffect(
      on(changes, () => {
        clearTimeout(timer);
        timer = setTimeout(open, OPEN_AFTER_MS);
      }),
    );
    onCleanup(() => clearTimeout(timer));
  });
  return (
    <main class="k2-ui ui-stage" ref={host}>
      <Live slug={props.slug} values={values} onRetry={retry} />
    </main>
  );
}
