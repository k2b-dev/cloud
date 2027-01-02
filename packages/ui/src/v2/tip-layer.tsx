import { createEffect, createSignal, onCleanup, runWithOwner, untrack } from "solid-js";
import { render } from "solid-js/web";
import { watchGone } from "../internal/watch-gone";
import { hasTip, useTip } from "./behavior/tip";
import { PageLayer } from "./page-layer";
import { CUT, hintCut } from "./pair-hint";

/** How long the pointer rests on a symbol before it says its name; a neighbour says it at once while one is open. */
const DELAY = 500;

type Layer = {
  /** Makes the control the tip's trigger, if it is not yet and has no tip of its own. */
  aim: (element: HTMLElement) => void;
  open: (element: HTMLElement) => void;
  /** Whether the tip still stands in the page: an in-place navigation may replace the end of the body. */
  alive: () => boolean;
};

const nameOf = (element: HTMLElement | undefined) => element?.getAttribute("aria-label") ?? "";
/** The words of a control's tip: its own, else its name. */
const wordsOf = (element: HTMLElement | undefined) => element?.dataset.k2Tip || nameOf(element);

/** The text of a control that holds nothing else, such as an action in a table row, stands between its paddings in full. */
const showsText = (element: HTMLElement) => {
  // not `scrollWidth`: WebKit counts the padding as room for the text, where the browser has cut it already
  const text = document.createRange();
  text.selectNodeContents(element);
  const words = text.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  const left = box.left + Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.paddingLeft);
  const right = box.right - Number.parseFloat(style.borderRightWidth) - Number.parseFloat(style.paddingRight);
  return words.width > 1 && words.left >= left - 1 && words.right <= right + 1;
};

/** The words stand on the screen in full, such as on a button that folds to its symbol only where it is narrow. */
const shows = (element: HTMLElement, words: string) =>
  element.childElementCount
    ? [...element.querySelectorAll("span")].some(
        (span) =>
          span.textContent?.trim() === words &&
          span.clientWidth > 1 &&
          span.scrollWidth <= span.clientWidth + 1 &&
          span.scrollHeight <= span.clientHeight + 1,
      )
    : element.textContent?.trim() === words && showsText(element);

const Tip = (props: { ready: (layer: Layer) => void }) => {
  const [at, setAt] = createSignal<HTMLElement>();
  const [words, setWords] = createSignal("");
  const [open, setOpen] = createSignal(false);
  let popup: HTMLElement | undefined;
  let made = 0;
  // The controls that can open the tip now, by the payload each passes: the one under the pointer, the one with the
  // focus and the one it is open at. Every other one is let go when the next is aimed at.
  const bound = new Map<string, { element: HTMLElement; letGo: () => void }>();
  /** The control a press began on: it keeps quiet until the pointer leaves it, also while it is dragged. */
  let held: HTMLElement | undefined;
  /** A control with nothing to say now: pressed, its own menu or panel open, or its words on the screen already. */
  const silent = (element: HTMLElement | undefined) =>
    !element ||
    element === held ||
    !element.hasAttribute("data-k2-tip") ||
    !words() ||
    element.matches('[aria-haspopup][aria-expanded="true"]') ||
    (!element.matches(CUT) && shows(element, words()));
  /** Words that are no name, such as "Double-click to edit" on every cell of a table. */
  const hint = (element: HTMLElement | undefined) => !nameOf(element).includes(words());
  // Such a hint does not run along with the pointer: after it closed, the same words wait the whole delay on the next
  // control, where another name would open at once.
  let last: { words: string; at: number } | undefined;
  let resting: ReturnType<typeof setTimeout> | undefined;
  /** The pointer left before the moment was over: it starts anew when the pointer comes back. */
  const calm = () => clearTimeout(resting);
  const close = () => {
    clearTimeout(resting);
    if (hint(at())) last = { words: words(), at: performance.now() };
    setOpen(false);
  };
  /** Opens the tip once the pointer has rested the whole moment on this control. */
  const rest = (element: HTMLElement) => {
    clearTimeout(resting);
    element.addEventListener("pointerleave", calm, { once: true });
    resting = setTimeout(() => {
      if (at() === element && element.matches(":hover, :focus-visible") && !silent(element)) setOpen(true);
    }, DELAY);
  };
  // A control that loses the focus closes its tip only once the next one has it. Closing redraws the page, and in WebKit
  // nothing has the focus in between: a bar that shows only while it holds the focus would go, and the focus with it.
  let leaving = false;
  const show = (element: HTMLElement | undefined) => {
    clearTimeout(resting);
    // a script moves the focus in one step (the arrows of a toolbar): the next control has the tip before the last lets go
    leaving = false;
    const other = element !== at();
    const same = wordsOf(element) === words();
    setAt(element);
    setWords(wordsOf(element));
    if (!open()) return;
    if (silent(element)) close();
    // the pointer came straight from the same words: the tip was open already, so nothing else opens it here
    else if (element && other && same && hint(element)) {
      close();
      rest(element);
    }
  };
  const change = (next: boolean) => {
    leaving = !next;
    if (!next) {
      queueMicrotask(() => {
        if (leaving) close();
      });
      return;
    }
    const element = at();
    // the same control again, which may have other words by now, or none
    setWords(wordsOf(element));
    if (!element || silent(element)) return close();
    // sooner than the delay after the same words: the tip came without its delay
    if (!hint(element) || last?.words !== words() || performance.now() - last.at > DELAY - 50) return setOpen(true);
    last.at = performance.now();
    rest(element);
  };
  const tip = useTip(
    () => ({
      delay: DELAY,
      open: open(),
      // a screen may focus the control in an effect of its own: what the tip reads must not make that effect run again
      onPayloadChange: (payload) => untrack(() => show(bound.get(String(payload))?.element)),
      onOpenChange: (next) => untrack(() => change(next)),
    }),
    "shared",
  );
  createEffect(() => {
    const element = at();
    if (!open() || !element) return;
    // the name can change while the tip shows it ("Play" to "Pause"), and the control can leave the page under it
    const read = () => {
      setWords(wordsOf(element));
      // a symbol that turned into its field (the search of a head) has nothing more to say
      if (!element.hasAttribute("data-k2-tip")) setOpen(false);
    };
    const named = new MutationObserver(read);
    named.observe(element, { attributeFilter: ["aria-label", "data-k2-tip"] });
    const letGo = watchGone(element, () => setOpen(false));
    // It belongs to this control alone and goes once neither the pointer nor the focus is there, however it opened: the
    // trigger closes only what it opened itself. A moment later, so a neighbour can take it over first.
    const left = () =>
      setTimeout(() => {
        if (open() && at() === element && !element.matches(":hover, :focus-visible, :has(:focus-visible)")) close();
      });
    for (const event of ["pointerleave", "focusout"]) element.addEventListener(event, left);
    onCleanup(() => {
      for (const event of ["pointerleave", "focusout"]) element.removeEventListener(event, left);
      named.disconnect();
      letGo();
    });
    read();
  });
  // The tip only repeats a name, so Escape closes it and still reaches what it stands on: a dialog whose first button
  // has the focus closes with one press.
  const escape = (event: KeyboardEvent) => {
    if (event.key === "Escape") close();
  };
  const press = (event: PointerEvent) => {
    close();
    const element = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-k2-tip]") : null;
    if (!element) return;
    held = element;
    const release = () => {
      if (held === element) held = undefined;
    };
    element.addEventListener("pointerleave", release, { once: true });
  };
  window.addEventListener("keydown", escape, true);
  window.addEventListener("pointerdown", press, true);
  onCleanup(() => {
    window.removeEventListener("keydown", escape, true);
    window.removeEventListener("pointerdown", press, true);
    clearTimeout(resting);
    for (const { letGo } of bound.values()) letGo();
  });
  const aim = (element: HTMLElement) => {
    let known = false;
    for (const [key, { element: other, letGo }] of bound) {
      const own = hasTip(other);
      if (other === element && !own) known = true;
      else if (own || (!(open() && at() === other) && !(other.isConnected && other.matches(":hover, :focus")))) {
        letGo();
        bound.delete(key);
      }
    }
    if (known || hasTip(element)) return;
    made += 1;
    const key = String(made);
    bound.set(key, { element, letGo: tip.bindTrigger(element, key) });
  };
  props.ready({
    aim,
    open: (element) => {
      show(element);
      setOpen(!silent(element));
    },
    alive: () => !popup || popup.isConnected,
  });
  // The control has its name already, so the tip only shows it. It names no part: it is none of the page, and whoever looks
  // for the open panel of a page does not meet it.
  return (
    <PageLayer from={at}>
      <tip.Popup
        ref={(element: HTMLElement) => {
          popup = element;
        }}
        class="k2-tip"
        side="top"
        sideOffset={6}
        collisionPadding={8}
        aria-hidden="true"
      >
        {words()}
      </tip.Popup>
    </PageLayer>
  );
};

let current: { layer: Layer; end: () => void } | undefined;

const mounted = (): Layer | undefined => {
  if (current && !current.layer.alive()) {
    current.end();
    current = undefined;
  }
  if (!current) {
    const made: { layer?: Layer } = {};
    // the tip stands at the end of the page (PageLayer); this root only holds it
    const end = runWithOwner(null, () => render(() => <Tip ready={(layer) => (made.layer = layer)} />, document.createElement("div")));
    if (made.layer && end) current = { layer: made.layer, end };
  }
  return current?.layer;
};

/** Words a person sees on the control; text for assistive technology alone (a box of 1 px) is none. */
const showsWords = (element: HTMLElement) => {
  const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const box = texts.currentNode.textContent?.trim() && texts.currentNode.parentElement?.getBoundingClientRect();
    if (box && box.width > 1 && box.height > 1) return true;
  }
  return false;
};

/** The controls whose name is only the hint they had: it follows the hint. */
const namedByHint = new WeakSet<HTMLElement>();
/** Turns the browser's hint of a symbol into its tip. */
const takeHint = (element: HTMLElement) => {
  const words = element.getAttribute("title");
  if (!words) return;
  element.removeAttribute("title");
  if (namedByHint.has(element) || !(element.hasAttribute("aria-label") || element.hasAttribute("aria-labelledby"))) {
    namedByHint.add(element);
    element.setAttribute("aria-label", words);
  }
  element.dataset.k2Tip = nameOf(element) === words ? "" : words;
};
// a screen that changes the hint later ("Show details" to "Hide details") writes a `title` again
let hints: MutationObserver | undefined;

/**
 * What has a tip at or around `element`. A text that can be cut (`CUT`) gets its words now, as they depend on its room; with none
 * of its own it leaves the tip to what stands around it, such as a cell that says how to edit it.
 */
const tipAt = (element: HTMLElement): HTMLElement | null => {
  const found = element.closest<HTMLElement>("[data-k2-tip]");
  if (!found?.matches(CUT)) return found;
  hintCut(found);
  return found.dataset.k2Tip ? found : (found.parentElement?.closest<HTMLElement>("[data-k2-tip]") ?? found);
};

/** The control at or around `element` that has a tip; a symbol with only the browser's hint gets one. */
const tipped = (element: HTMLElement): HTMLElement | null => {
  if (!element.hasAttribute("data-k2-tip") && element.title && !showsWords(element)) {
    takeHint(element);
    hints ??= new MutationObserver((changes) => {
      for (const { target } of changes) takeHint(target as HTMLElement);
    });
    hints.observe(element, { attributeFilter: ["title"] });
  }
  return tipAt(element);
};

/** The keyboard is on this control, or on a link inside a text that can be cut, which has no tip of its own. */
const onKeyboard = (element: HTMLElement) =>
  element.matches(":focus-visible") || (element.matches(CUT) && element.matches(":has(:focus-visible)"));

/**
 * The pointer or the focus is about to enter this control. Untracked: `focus()` in an effect of a screen comes here
 * before it returns, and an effect that read the tip would take the focus back with the next hover.
 */
export const aimTip = (element: HTMLElement) =>
  untrack(() => {
    const found = tipAt(element);
    if (found) {
      const layer = mounted();
      layer?.aim(found);
      // the focus of a link inside a text does not reach the text, the tip's trigger
      if (found.matches(CUT) && !found.matches(":focus") && onKeyboard(found)) layer?.open(found);
    }
    // a control that brings its own tip drops its `title` as the pointer enters: only what is still there after that counts
    if (found !== element) setTimeout(() => element.title && tipped(element) === element && wakeTip(element));
  });

/** The pointer or the focus entered this control while the tip was loading. */
export const wakeTip = (element: HTMLElement) => {
  const found = tipped(element);
  const layer = found && mounted();
  if (!layer || hasTip(found)) return;
  layer.aim(found);
  if (onKeyboard(found)) layer.open(found);
  // the browser told it before the tip listened: say it again to the control alone, so the delay runs from here
  else if (found.matches(":hover")) found.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
};
