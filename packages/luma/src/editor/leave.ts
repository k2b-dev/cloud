import { protectUnsavedInput } from "@k2b/ssr/nav";
import { confirm } from "@k2b/ui/v2";
import type { EditorMessages } from "./messages";

/**
 * Asks before unsaved edits are lost, and resolves to true when the person may leave. The same question answers a page
 * change inside the application, and the browser asks with its own words before it leaves the page.
 */
export const createLeave = (unsaved: () => boolean, t: () => EditorMessages): (() => Promise<boolean>) => {
  let question: Promise<boolean> | undefined;
  const mayLeave = async () => {
    if (!unsaved()) return true;
    question ??= confirm({
      title: t().discard,
      description: t().discardText,
      confirm: t().discardConfirm,
      cancel: t().discardCancel,
      danger: true,
    }).finally(() => {
      question = undefined;
    });
    return question;
  };
  protectUnsavedInput({ dirty: unsaved, confirm: mayLeave });
  return mayLeave;
};
