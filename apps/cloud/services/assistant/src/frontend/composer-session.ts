import type { AiComposerSendInput } from "@k2b/cloud/ai/ui";
import type { PanelPageContext } from "@k2b/cloud/contracts";

/** The server revision belongs to the local content, not the latest conversation fetch. */
export type ComposerSession = {
  /** undefined before input, null when the user types without a target or removes it. */
  view?: ReturnType<typeof viewForDraft>;
  baseRevision: number;
  /**
   * What this page had saved in the chat before this text moved into it, as after a new chat whose creation was repeated.
   * The person has not seen that text beside this one.
   */
  unseenOwnRevision?: number;
  editGeneration: number;
  dirty: boolean;
  saving: boolean;
  conflict: boolean;
  /** A message took the field's text and waits for a save. It must not go out over a version that came after the tap. */
  waiting?: boolean;
};
export const newComposerSession = (baseRevision = 0): ComposerSession => ({
  baseRevision,
  editGeneration: 0,
  dirty: false,
  saving: false,
  conflict: false,
});
export const editComposerSession = (session: ComposerSession): void => {
  session.editGeneration++;
  session.dirty = true;
};
/**
 * A newer version is stored. A text in the field that is not saved yet and differs from it is a conflict. `field` says
 * when it is none: `same` text on both sides, or an empty field that the newer version may `replace`.
 */
export const observeComposerRevision = (
  session: ComposerSession,
  revision: number,
  field: () => "same" | "replace" | false = () => false,
): "keep" | "hydrate" | "conflict" => {
  if (revision <= session.baseRevision || session.saving) return "keep";
  const compared = !session.waiting && (session.dirty ? field() : "replace");
  if (!compared) {
    session.conflict = true;
    return "conflict";
  }
  session.baseRevision = revision;
  session.conflict = false;
  return compared === "same" ? "keep" : "hydrate";
};
/** Later local edits build on this own save, but never on an unseen remote save. */
export const confirmComposerSave = (session: ComposerSession, revision: number, generation: number): void => {
  session.baseRevision = revision;
  session.dirty = session.editGeneration !== generation;
};
/** A failed submit restores the original composer and advances its edit generation.
 * Compare that restored content, including File identity, before clearing an accepted submission. */
const submissionContent = (input: AiComposerSendInput) =>
  JSON.stringify({
    message: input.message,
    content: input.content,
    draftContent: input.draftContent,
    resources: input.resources,
    quotes: input.quotes,
    storedFiles: input.storedFiles,
  });
export const sameComposerSubmission = (current: AiComposerSendInput, submitted: AiComposerSendInput): boolean =>
  submissionContent(current) === submissionContent(submitted) &&
  (current.files?.length ?? 0) === (submitted.files?.length ?? 0) &&
  (current.files ?? []).every((file, index) => file === submitted.files?.[index]);

/** A view belongs to one draft, even when its chat receives a permanent ID. Keep only locators. */
export function viewForDraft(page: PanelPageContext | null) {
  if (!page?.open?.length) return null;
  const { app, scope, open } = page;
  return { app, open, ...(scope?.type.startsWith(app + ".") ? { scope } : {}) };
}

export function editDraftView(session: ComposerSession, text: string, page: PanelPageContext | null) {
  if (!text.trim()) delete session.view;
  else if (session.view === undefined) session.view = viewForDraft(page);
}
