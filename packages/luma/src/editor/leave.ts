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
  /** What a person would lose with these photos: edits, and files of other photos that are still being made or stored. */
  const lost = (photos: readonly Blob[]) => {
    const unsaved = photos.filter((source) => edits(source)?.session.unsaved());
    const underway = photos.filter((source) => !unsaved.includes(source) && edits(source)?.saving.underway());
    return { unsaved, underway, all: [...unsaved, ...underway] };
  };
  /** So many photos, and with one of several its name. */
  const words = (photos: readonly Blob[]) => ({
    count: photos.length,
    name: sources().length > 1 && photos[0] ? nameOf(photos[0]) : undefined,
  });
  let question: { photos: readonly Blob[]; answer: Promise<boolean> } | undefined;

  const mayLeave = async (photos: readonly Blob[]): Promise<boolean> => {
    const { unsaved, underway, all } = lost(photos);
    if (!all.length) return true;
    // Two ways out at once ask once. An answer about one photo says nothing about another one.
    if (question) {
      const { photos: asked, answer } = question;
      if (all.every((source) => asked.includes(source))) return answer;
      await answer;
      return mayLeave(photos);
    }
    const answer = confirm(
      unsaved.length
        ? {
            title: t().discard,
            description: [t().discardText(words(unsaved)), underway.length && t().stopsAsWell(words(underway))].filter(Boolean).join(" "),
            confirm: t().discardConfirm,
            cancel: t().discardCancel,
            danger: true,
          }
        : {
            title: t().stopSaving,
            description: t().stopSavingText(words(underway)),
            confirm: t().stopSavingConfirm,
            cancel: t().stopSavingCancel,
            danger: true,
          },
    ).finally(() => {
      question = undefined;
    });
    question = { photos: all, answer };
    return answer;
  };
  protectUnsavedInput({ dirty: () => lost(sources()).all.length > 0, confirm: () => mayLeave(sources()) });
  return mayLeave;
};
