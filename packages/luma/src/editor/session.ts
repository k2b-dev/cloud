import { batch, createMemo, createSignal, onCleanup } from "solid-js";
import { suggestAdjustments } from "../auto";
import { amend, canRedo, canUndo, commit, currentStep, hasUnsavedEdits, markSaved, redo, startHistory, undo } from "../history";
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

  const finish = (next: EditState) =>
    batch(() => {
      clearTimeout(rest);
      setDraft(undefined);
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
  const kept = (change: Change) => (state: EditState) => keepTexts(state, change(state), photo);
  const edit = (change: Change) => {
    settle();
    finish(kept(change)(committed()));
  };
  /** A drag starts again from the last edit with each step, and an arrow key goes on from where the one before ended. */
  const follow = (change: Change, from = committed) => {
    arrive();
    clearTimeout(rest);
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
    /** Changes every state that is there, also one on its way, which goes on. It is no step. */
    amend: (change: Change) => {
      // A state may be a step and that of "Auto" at once, and stays the same one.
      const changed = new Map<EditState, EditState>();
      const once = (state: EditState) => {
        const next = changed.get(state) ?? kept(change)(state);
        changed.set(state, next);
        return next;
      };
      batch(() => {
        setHistory((history) => amend(history, once));
        setAutomatic((state) => state && once(state));
        setDraft((state) => state && once(state));
      });
    },
    follow: (change: Change) => follow(change),
    /** Follows an arrow key. All the keys until the person rests, or does something else, are one step. */
    followKeys: (change: Change) => {
      follow(change, state);
      rest = setTimeout(settle, keysRest);
    },
    settle,
    /** Forgets a drag that is on its way. */
    cancel: () => {
      clearTimeout(rest);
      setDraft(undefined);
    },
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
