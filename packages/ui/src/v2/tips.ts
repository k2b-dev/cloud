/**
 * The tip of a symbol: a control that shows no words says its name in the page's one tip, on hover and on the keyboard's
 * focus. The control only carries `data-k2-tip` (written by the server as well); the tip itself, its delay and its place
 * (`tip-layer.tsx`) load with the first hover or focus, so a page with hundreds of row buttons costs the same as before.
 *
 * A button or link that still has the browser's own hint (`title`) reaches the layer too: the layer takes it over where
 * the control shows no words, so a page never mixes two kinds of tips.
 */
import { isServer } from "solid-js/web";
import { hintPair } from "./pair-hint";

type TipLayer = typeof import("./tip-layer");

let layer: TipLayer | undefined;
let asked = false;
let started = false;
const CONTROLS = "[data-k2-tip],button[title],a[title],[role=button][title]";
/** What the pointer or the keyboard reached while the layer was on its way. */
let waiting: HTMLElement | undefined;

const reach = (event: Event) => {
  // a touch never opens a tip: the name stays with assistive technology
  if (event instanceof PointerEvent && event.pointerType === "touch") return;
  const pair = event.target instanceof Element && event.target.closest<HTMLElement>(".k2-cell-lines[data-pair]");
  if (pair) hintPair(pair);
  const element = event.target instanceof Element ? event.target.closest<HTMLElement>(CONTROLS) : null;
  if (layer) {
    if (element) layer.aimTip(element);
    return;
  }
  waiting = element ?? undefined;
  if (!element || asked) return;
  asked = true;
  void import("./tip-layer").then(
    (loaded) => {
      layer = loaded;
      if (waiting) loaded.wakeTip(waiting);
      waiting = undefined;
    },
    // the next hover or focus asks again
    () => {
      asked = false;
    },
  );
};

/**
 * The value of `data-k2-tip` of a control: its own words for the tip, or none for its `aria-label`. The first one on the
 * page starts the one listener that all of them share.
 */
export const tipText = (text = ""): string => {
  if (!isServer && !started) {
    started = true;
    // captured, so the control is the tip's trigger before the browser tells it that the pointer or the focus entered
    document.addEventListener("pointerover", reach, true);
    document.addEventListener("focusin", reach, true);
    // a press before the layer is there: the person has already acted
    document.addEventListener("pointerdown", () => (waiting = undefined), true);
  }
  return text;
};
