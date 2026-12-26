import { batch, createMemo, createSignal, onCleanup } from "solid-js";
import { suggestAdjustments } from "../auto";
import { canRedo, canUndo, commit, currentStep, hasUnsavedEdits, markSaved, redo, startHistory, undo } from "../history";
import { keepTexts } from "../layers";
import type { Photo } from "../photo";
import { type Adjustments, type EditState, neutralAdjustments } from "../state";

const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** How long "Auto" moves the sliders. */
const autoTime = 450;
/** Arrow keys that follow each other within this time are one step to undo. */
const keysRest = 700;

export type Change = (state: EditState) => EditState;

/**
 * The edits of one photo. `edit` makes a change one step to undo. While a person still drags, `follow` shows the state
 * on its way, and `settle` at the end makes one step of all of it. Every change goes through one of them, so this is where
 * texts are kept in the picture.
 */
export const createSession = (photo: Photo) => {
  const [history, setHistory] = createSignal(startHistory());
  const [draft, setDraft] = createSignal<EditState>();
  /** The state that "Auto" made last. */
  const [automatic, setAutomatic] = createSignal<EditState>();
  const committed = createMemo(() => currentStep(history()).state);
  const state = () => draft() ?? committed();
  let animation: { frame: number; end: EditState } | undefined;
  let rest: ReturnType<typeof setTimeout> | undefined;

  /** Forgets what is on its way. */
  const cancel = () => {
    clearTimeout(rest);
    rest = undefined;
    setDraft(undefined);
  };
  const finish = (next: EditState) =>
    batch(() => {
      cancel();
      // A drag that came back to its start is no edit.
      if (JSON.stringify(next) !== JSON.stringify(committed())) setHistory((history) => commit(history, next));
    });
  /** Lets "Auto" arrive at once. */
  const arrive = () => {
    if (!animation) return;
    cancelAnimationFrame(animation.frame);
    const { end } = animation;
    animation = undefined;
    finish(end);
  };
  /** Ends what is still on its way. A drag counts as it is now. */
  const settle = () => {
    arrive();
    const now = draft();
    if (now) finish(now);
  };
  const kept = (change: Change, state: EditState) => keepTexts(state, change(state), photo);
  const edit = (change: Change) => {
    settle();
    finish(kept(change, committed()));
  };
  /** Makes one step of a change that comes while the person does something else. A drag, or a text in its field, goes on with it. */
  const editMeanwhile = (change: Change) => {
    const now = draft();
    // Arrow keys and "Auto" have nothing in the hand of the person that could go on.
    if (!now || animation || rest !== undefined) return edit(change);
    batch(() => {
      finish(kept(change, committed()));
      setDraft(kept(change, now));
    });
  };
  /** A drag starts again from the last edit with each step, and an arrow key goes on from where the one before ended. */
  const follow = (change: Change, from = committed) => {
    arrive();
    clearTimeout(rest);
    rest = undefined;
    setDraft(keepTexts(from(), change(state()), photo));
  };
  const go = (step: typeof undo) => () =>
    batch(() => {
      settle();
      setHistory(step);
    });

  const auto = () => {
    settle();
    const from = committed();
    const values = suggestAdjustments(photo, from);
    const at = (share: number): EditState => {
      const between = (key: keyof typeof values) => from.adjustments[key] + (values[key] - from.adjustments[key]) * share;
      const [brightness, contrast, saturation, warmth] = [
        between("brightness"),
        between("contrast"),
        between("saturation"),
        between("warmth"),
      ];
      return { ...from, adjustments: { ...from.adjustments, brightness, contrast, saturation, warmth } };
    };
    const end = { ...from, adjustments: { ...from.adjustments, ...values } };
    if (JSON.stringify(end) === JSON.stringify(from)) return;
    setAutomatic(end);
    if (reducedMotion()) return finish(end);
    const start = performance.now();
    const move = () => {
      const way = (performance.now() - start) / autoTime;
      if (way >= 1) return arrive();
      setDraft(at(1 - (1 - way) ** 3));
      animation = { frame: requestAnimationFrame(move), end };
    };
    animation = { frame: requestAnimationFrame(move), end };
  };
  onCleanup(() => {
    if (animation) cancelAnimationFrame(animation.frame);
    clearTimeout(rest);
  });

  return {
    /** What the person sees: a drag on its way, or the last edit. */
    state,
    /** The last edit. */
    committed,
    /** Whether a drag or an animation is on its way. */
    moving: () => draft() !== undefined,
    edit,
    editMeanwhile,
    follow: (change: Change) => follow(change),
    /** Follows an arrow key. All the keys until the person rests, or does something else, are one step. */
    followKeys: (change: Change) => {
      follow(change, state);
      rest = setTimeout(settle, keysRest);
    },
    settle,
    cancel,
    auto,
    /** Whether "Auto" chose the present value. Once "Auto" is undone, the same value is one that the person chose. */
    isAuto: (key: keyof Adjustments) => {
      const { steps, index } = history();
      const now = state().adjustments[key];
      return (
        now !== neutralAdjustments[key] &&
        now === automatic()?.adjustments[key] &&
        steps.some((step, place) => place <= index && step.state === automatic())
      );
    },
    undo: go(undo),
    redo: go(redo),
    canUndo: () => canUndo(history()) || draft() !== undefined,
    canRedo: () => canRedo(history()),
    unsaved: () => hasUnsavedEdits(history()) || draft() !== undefined,
    /** The present step, to be marked as saved once the caller has it. */
    step: () => currentStep(history()),
    markSaved: (step: ReturnType<typeof currentStep>) => setHistory((history) => markSaved(history, step)),
  };
};
export type Session = ReturnType<typeof createSession>;
