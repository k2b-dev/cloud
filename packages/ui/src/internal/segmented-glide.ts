import { prefersReducedMotion } from "../motion";

/**
 * The white field of a segmented control glides to the value a person chooses (styles/segmented-glide.css).
 *
 * The chosen value keeps its own background. A choice with a press or a key reads where the values stand, before
 * anything is written, and watches the marks. When the mark reaches another value, only a pseudo-element of that value
 * moves there from the old place. So nothing is read before the first choice, a value the program sets alone moves
 * nothing, and a refused choice leaves the field where the mark is.
 */

type Box = { x: number; y: number; w: number; h: number };
type Pending = { from: HTMLElement; rect: Box; boxes: Map<Element, Box>; late: boolean; observer: MutationObserver };

/** How a value of a segmented control is marked as chosen; the stylesheet names the same marks. */
const CHOSEN =
  '[aria-checked="true"], [aria-pressed="true"], [aria-current]:not([aria-current="false"]), [data-selected="true"], :has(> input:checked)';
const MARKS = ["aria-checked", "aria-pressed", "aria-current", "data-selected"];
const GLIDE = "data-k2-seg-glide";
const GLIDING = "data-k2-seg-gliding";
const FROM = ["--k2-seg-from-x", "--k2-seg-from-y", "--k2-seg-from-w", "--k2-seg-from-h"];

const pending = new WeakMap<HTMLElement, Pending>();

/** The one chosen value; none while no value or several are marked, as between two writes of the program. */
const chosen = (track: HTMLElement) => {
  const marked = [...track.children].filter((child): child is HTMLElement => child instanceof HTMLElement && child.matches(CHOSEN));
  return marked.length === 1 ? marked[0] : undefined;
};

/** A value's place in the layout: what scrolls or scales the control as a whole moves nothing in it. */
const boxOf = (value: HTMLElement): Box => ({ x: value.offsetLeft, y: value.offsetTop, w: value.offsetWidth, h: value.offsetHeight });

/** Where the field of a value is drawn now: in the middle of a glide, between two places. */
const drawn = (value: HTMLElement, box: Box): Box => {
  if (!value.hasAttribute(GLIDE)) return box;
  const transform = getComputedStyle(value, "::before").transform;
  if (!transform || transform === "none") return box;
  const { a, d, e, f } = new DOMMatrixReadOnly(transform);
  return { x: box.x + e, y: box.y + f, w: box.w * a, h: box.h * d };
};

const rest = (value: Element) => {
  value.removeAttribute(GLIDE);
  if (value instanceof HTMLElement) for (const name of FROM) value.style.removeProperty(name);
};

/** Lets the field glide if the mark has moved since the choice began. */
const move = (track: HTMLElement): boolean => {
  const choice = pending.get(track);
  const to = chosen(track);
  if (!choice || !to || to === choice.from) return false;
  choice.observer.disconnect();
  pending.delete(track);
  // An answer that came in a later frame may find another layout, and a value drawn anew has no place yet.
  const late = choice.late;
  if (late && !choice.from.isConnected) return true;
  const rect = late ? boxOf(choice.from) : choice.rect;
  const box = (!late && choice.boxes.get(to)) || boxOf(to);
  for (const value of track.querySelectorAll(`:scope > [${GLIDE}]`)) rest(value);
  if (!box.w || !box.h || !rect.w) return true;
  const from = [`${rect.x - box.x}px`, `${rect.y - box.y}px`, String(rect.w / box.w), String(rect.h / box.h)];
  FROM.forEach((name, index) => to.style.setProperty(name, from[index]!));
  track.setAttribute(GLIDING, "");
  to.setAttribute(GLIDE, "");
  return true;
};

/**
 * A person is choosing a value of `track`: call it before the mark changes. The listeners of `segmentedGlide` do that
 * for a press and a key; a script that marks the value itself in its own press handler calls it first.
 */
export const startSegmentedChoice = (track: HTMLElement, timed = true): void => {
  // the second event of one choice, such as the radio's own click after its label's
  if (move(track)) return;
  // forced colours draw the chosen value in the system's selection, with its own text colour: it stays there
  if (prefersReducedMotion() || matchMedia("(forced-colors: active)").matches) return;
  const from = chosen(track);
  if (!from) return;
  // every place in one go, before anything is written, so that a choice forces no extra layout
  const boxes = new Map<Element, Box>();
  for (const child of track.children) if (child instanceof HTMLElement) boxes.set(child, boxOf(child));
  const box = boxes.get(from)!;
  if (!box.w) return;
  const rect = drawn(from, box);
  pending.get(track)?.observer.disconnect();
  const choice: Pending = { from, rect, boxes, late: false, observer: new MutationObserver(() => move(track)) };
  pending.set(track, choice);
  requestAnimationFrame(() => {
    // a press can last many frames before it chooses
    choice.late = timed;
    if (pending.get(track) === choice && !track.querySelector(`:scope > [${GLIDE}]`)) track.removeAttribute(GLIDING);
  });
  // before the mark changes, so that the old value loses its background at once, without a transition of its own
  track.setAttribute(GLIDING, "");
  choice.observer.observe(track, { subtree: true, childList: true, attributeFilter: MARKS });
};

const KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Enter", " "]);
const wired = new WeakSet<HTMLElement>();

/** The listeners of one control. `applies` says whether the element is drawn as a segmented control at this moment. */
export const wireSegmentedGlide = (track: HTMLElement, applies?: () => boolean): void => {
  if (wired.has(track)) return;
  wired.add(track);
  const start = (timed = true) => {
    if (!applies || applies()) startSegmentedChoice(track, timed);
  };
  // a native radio is checked before its click is told, so its places are read at the press
  track.addEventListener("pointerdown", () => track.querySelector(':scope > * > input[type="radio"]') && start(false), true);
  track.addEventListener("click", () => start(), true);
  track.addEventListener("keydown", (event) => KEYS.has(event.key) && start(), true);
  // native radios mark no attribute
  track.addEventListener("change", () => move(track));
  const end = (event: AnimationEvent) => {
    const value = event.target;
    if (!(value instanceof HTMLElement) || !event.animationName.startsWith("k2-seg-glide")) return;
    // a newer glide of the same value goes on: a transition of its words is no part of one
    const glides = value
      .getAnimations({ subtree: true })
      .some(
        (running) =>
          running instanceof CSSAnimation && running.animationName.startsWith("k2-seg-glide") && running.playState !== "finished",
      );
    if (glides) return;
    rest(value);
    // The control keeps its rule for one more style: else the value's own background would fade in once more.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (!pending.has(track) && !track.querySelector(`:scope > [${GLIDE}]`)) track.removeAttribute(GLIDING);
      }),
    );
  };
  track.addEventListener("animationend", end);
  track.addEventListener("animationcancel", end);
};

/**
 * Lets the white field of a segmented control glide to a chosen value. For a control an application draws itself from
 * the `--k2-seg-*` tokens: give the track this function as its `ref`. The track's direct children are the values, the
 * chosen one marked with `aria-checked`, `aria-pressed`, `aria-current` or a checked radio inside it. The `SegmentedControl` of `@k2b/ui` does this itself.
 */
export const segmentedGlide = (track: HTMLElement): void => wireSegmentedGlide(track);
