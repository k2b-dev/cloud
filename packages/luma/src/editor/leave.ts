import { protectUnsavedInput } from "@k2b/ssr/nav";
import { confirm } from "@k2b/ui/v2";
import type { EditorMessages } from "./messages";
import type { EditorModel } from "./model";

/** What a person would lose by leaving now: edits, or a file that is still being made or stored. */
const lost = (model: EditorModel | undefined): "edits" | "file" | undefined => {
  if (model?.session.unsaved()) return "edits";
  return model?.saving.underway() ? "file" : undefined;
};

/**
 * The one rule for every way out: it asks before something is lost, and resolves to true when the person may leave. Close,
 * Escape, a dialog of the caller and another photo call it. A page change inside the application gets the same question, and
 * the browser asks with its own words before it leaves the page.
 */
export const createLeave = (model: () => EditorModel | undefined, t: () => EditorMessages): (() => Promise<boolean>) => {
  let question: Promise<boolean> | undefined;
  const mayLeave = async () => {
    const what = lost(model());
    if (!what) return true;
    question ??= confirm(
      what === "edits"
        ? { title: t().discard, description: t().discardText, confirm: t().discardConfirm, cancel: t().discardCancel, danger: true }
        : {
            title: t().stopSaving,
            description: t().stopSavingText,
            confirm: t().stopSavingConfirm,
            cancel: t().stopSavingCancel,
            danger: true,
          },
    ).finally(() => {
      question = undefined;
    });
    return question;
  };
  protectUnsavedInput({ dirty: () => lost(model()) !== undefined, confirm: mayLeave });
  return mayLeave;
};
