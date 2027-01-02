/**
 * The toolbar and keyboard commands of the text. Their edits are in `format.ts`, which loads after the first part of the
 * editor. A command that comes earlier waits for it, and runs once, at the place where the person gave it.
 */
import type { EditorView } from "@codemirror/view";
import { deferredParts } from "./clipboard";
import { addWaiting, waiting } from "./clipboard-loading";
import type { CommandName } from "./format";
import { later, tableTools } from "./table";

const command =
  (name: CommandName) =>
  (view: EditorView): boolean => {
    const { readOnly, selection } = view.state;
    if (readOnly) return false;
    const parts = deferredParts();
    if (parts) return parts.runCommand(view, tableTools, name);
    const own = addWaiting(view, { selection, since: [] });
    later(
      view,
      name,
      () => true,
      (parts) => parts.runCommand(view, tableTools, name, own, waiting.get(view)),
    )?.finally(() => waiting.get(view)!.delete(own));
    return true;
  };

export const commands = {
  bold: command("bold"),
  italic: command("italic"),
  code: command("code"),
  strike: command("strike"),
  heading: command("heading"),
  heading1: command("heading1"),
  heading2: command("heading2"),
  heading3: command("heading3"),
  codeBlock: command("codeBlock"),
  bulletList: command("bulletList"),
  orderedList: command("orderedList"),
  quote: command("quote"),
  link: command("link"),
  table: command("table"),
  rule: command("rule"),
};
