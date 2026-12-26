import { describe, expect, test } from "bun:test";
import { amend, canRedo, canUndo, commit, currentStep, hasUnsavedEdits, markSaved, redo, startHistory, undo, undoLimit } from "./history";
import { initialState } from "./state";

const turn = (straighten: number) => ({ ...initialState(), straighten });

describe("undo and redo", () => {
  test("keeps the last 50 edits of every kind and shares what did not change", () => {
    let history = startHistory();
    const marks = [{ id: 1, tool: "pen" as const, color: "red", width: 1, points: [{ x: 0, y: 0 }] }];
    history = commit(history, { ...initialState(), marks });
    for (let step = 1; step <= 70; step++) history = commit(history, { ...currentStep(history).state, straighten: step / 10 });
    expect(undoLimit).toBe(50);
    expect(history.steps.length).toBe(51);
    expect(new Set(history.steps.map(({ state }) => state.marks)).size).toBe(1);
    while (canUndo(history)) history = undo(history);
    expect(currentStep(history).state.straighten).toBe(2);
    expect(undo(history)).toBe(history);
  });

  test("a new edit after undo replaces what could be redone", () => {
    let history = commit(commit(startHistory(), turn(1)), turn(2));
    history = undo(history);
    expect(currentStep(redo(history)).state.straighten).toBe(2);
    history = commit(history, turn(3));
    expect(canRedo(history)).toBe(false);
    expect(redo(history)).toBe(history);
    expect(currentStep(undo(history)).state.straighten).toBe(1);
  });

  test("changing the states that are there is no step, and a saved state stays saved", () => {
    let history = markSaved(commit(startHistory(), turn(1)));
    history = undo(commit(commit(history, turn(2)), turn(3)));
    const first = history.steps[0];
    history = amend(history, (state) => (state.straighten ? { ...state, straighten: state.straighten * 10 } : state));
    expect(history.steps.map(({ state }) => state.straighten)).toEqual([0, 10, 20, 30]);
    expect([history.steps[0] === first, history.index, hasUnsavedEdits(history)]).toEqual([true, 2, true]);
    expect(hasUnsavedEdits(undo(history))).toBe(false);
  });

  test("going back to the saved step leaves nothing to save, a new edit at the same place does", () => {
    let history = markSaved(commit(startHistory(), turn(10)));
    expect(hasUnsavedEdits(history)).toBe(false);
    history = commit(history, turn(15));
    expect(hasUnsavedEdits(history)).toBe(true);
    history = undo(history);
    expect(hasUnsavedEdits(history)).toBe(false);
    expect(hasUnsavedEdits(commit(undo(history), turn(20)))).toBe(true);
  });

  test("a save that took its time marks only the step it saved", () => {
    let history = commit(startHistory(), turn(1));
    const saving = currentStep(history);
    history = markSaved(commit(history, turn(2)), saving);
    expect(hasUnsavedEdits(history)).toBe(true);
    expect(hasUnsavedEdits(undo(history))).toBe(false);
  });
});
