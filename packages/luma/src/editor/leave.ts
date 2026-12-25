import { protectUnsavedInput } from "@k2b/ssr/nav";
import { confirm } from "@k2b/ui/v2";
import type { Edits } from "./edits";
import type { EditorMessages } from "./messages";

type Photos = {
  sources: () => readonly Blob[];
  edits: (source: Blob) => Edits | undefined;
  nameOf: (source: Blob) => string;
};

/**
 * The one rule for every way out: it asks before something is lost, and resolves to true when the person may leave. Close,
 * Escape, a dialog of the caller and a photo that the caller takes away call it, with the photos that would go. A page
 * change inside the application gets the same question about all of them, and the browser asks with its own words before it
 * leaves the page.
 */
export const createLeave = ({ sources, edits, nameOf }: Photos, t: () => EditorMessages) => {
  /** What a person would lose with these photos: edits, or files that are still being made or stored. */
  const lost = (photos: readonly Blob[]) => {
    const unsaved = photos.filter((source) => edits(source)?.session.unsaved());
    if (unsaved.length) return { what: "edits", photos: unsaved } as const;
    const underway = photos.filter((source) => edits(source)?.saving.underway());
    return underway.length ? ({ what: "file", photos: underway } as const) : undefined;
  };
  let question: { photos: readonly Blob[]; answer: Promise<boolean> } | undefined;

  const mayLeave = async (photos: readonly Blob[]): Promise<boolean> => {
    const loss = lost(photos);
    if (!loss) return true;
    // Two ways out at once ask once. An answer about one photo says nothing about another one.
    if (question) {
      const { photos: asked, answer } = question;
      if (loss.photos.every((source) => asked.includes(source))) return answer;
      await answer;
      return mayLeave(photos);
    }
    const words = { count: loss.photos.length, name: sources().length > 1 ? nameOf(loss.photos[0]!) : undefined };
    const answer = confirm(
      loss.what === "edits"
        ? { title: t().discard, description: t().discardText(words), confirm: t().discardConfirm, cancel: t().discardCancel, danger: true }
        : {
            title: t().stopSaving,
            description: t().stopSavingText(words),
            confirm: t().stopSavingConfirm,
            cancel: t().stopSavingCancel,
            danger: true,
          },
    ).finally(() => {
      question = undefined;
    });
    question = { photos: loss.photos, answer };
    return answer;
  };
  protectUnsavedInput({ dirty: () => lost(sources()) !== undefined, confirm: () => mayLeave(sources()) });
  return mayLeave;
};
