import { type EditState, initialState } from "./state";

type Step = { state: EditState };
/**
 * The states a person can go back to. A step is a state, never a picture: a new step shares every mark with the step
 * before that it did not change.
 */
export type History = { steps: readonly Step[]; index: number; saved: Step };

/** Undo reaches this many edits back. An older step is forgotten when a new one is added. */
export const undoLimit = 50;

export const startHistory = (state: EditState = initialState()): History => {
  const step = { state };
  return { steps: [step], index: 0, saved: step };
};
export const currentStep = ({ steps, index }: History): Step => {
  const step = steps[index];
  if (!step) throw new RangeError("The history has no step at its index");
  return step;
};
export const commit = (history: History, state: EditState): History => {
  if (state === currentStep(history).state) return history;
  const steps = [...history.steps.slice(0, history.index + 1), { state }].slice(-(undoLimit + 1));
  return { ...history, steps, index: steps.length - 1 };
};
export const canUndo = ({ index }: History): boolean => index > 0;
export const canRedo = ({ steps, index }: History): boolean => index < steps.length - 1;
export const undo = (history: History): History => (canUndo(history) ? { ...history, index: history.index - 1 } : history);
export const redo = (history: History): History => (canRedo(history) ? { ...history, index: history.index + 1 } : history);
/** Changes the states that are there without a new step, such as when something arrives that a person chose earlier. */
export const amend = (history: History, change: (state: EditState) => EditState): History => {
  const steps = history.steps.map((step) => {
    const state = change(step.state);
    return state === step.state ? step : { state };
  });
  return { ...history, steps, saved: steps[history.steps.indexOf(history.saved)] ?? history.saved };
};

/** Whether the current step is another one than the saved one. Going back to the saved step makes it false again. */
export const hasUnsavedEdits = (history: History): boolean => currentStep(history) !== history.saved;
/** Call it with the step that was saved, because a person may have gone on while saving took its time. */
export const markSaved = (history: History, step = currentStep(history)): History => ({ ...history, saved: step });
