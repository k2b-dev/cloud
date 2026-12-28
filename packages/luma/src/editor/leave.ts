import { protectUnsavedInput } from "@k2b/ssr/nav";
import { confirm, useLocale } from "@k2b/ui/v2";
import type { Edits } from "./edits";
import type { EditorMessages } from "./messages";
import type { EditorPhoto, PhotoKey } from "./photos";
import { askToSaveFirst } from "./SaveFirst";
import type { Thumbs } from "./thumbs";

type Photos = {
  keys: () => readonly PhotoKey[];
  edits: (key: PhotoKey) => Edits | undefined;
  nameOf: (key: PhotoKey) => string;
  find: (key: PhotoKey) => EditorPhoto | undefined;
  thumbs: Thumbs;
  /** Whether the caller can store a photo, so that the question offers it. */
  canSave: () => boolean;
};

const isUnderway = (edits: Edits | undefined) => edits?.saving.underway() || edits?.exporting.underway();

/**
 * The one rule for every way out: it asks before something is lost, and resolves to true when the person may leave. Close,
 * Escape, a dialog of the caller and a photo that the caller takes away call it, with the photos that would go. A page
 * change inside the application gets the same question about all of them, and the browser asks with its own words before it
 * leaves the page.
 */
export const createLeave = ({ keys, edits, nameOf, find, thumbs, canSave }: Photos, t: () => EditorMessages) => {
  const locale = useLocale();
  /** What a person would lose with these photos: edits, and files of other photos that are still being made or stored. */
  const lost = (photos: readonly PhotoKey[]) => {
    const unsaved = photos.filter((key) => edits(key)?.session.unsaved());
    const underway = photos.filter((key) => !unsaved.includes(key) && isUnderway(edits(key)));
    return { unsaved, underway, all: [...unsaved, ...underway] };
  };
  /** So many photos, and with one of several its name. */
  const words = (photos: readonly PhotoKey[]) => ({
    count: photos.length,
    name: keys().length > 1 && photos[0] ? nameOf(photos[0]) : undefined,
  });
  /**
   * Stores these photos one after another, because a full photo needs much memory, and ends with the first one that fails: the
   * editor says why, and the others keep their edits. A save or an export that runs already is waited for and not made again.
   */
  const store = async (unsaved: readonly PhotoKey[], underway: readonly PhotoKey[], isWaiting: () => boolean) => {
    for (const key of unsaved) {
      // The save that runs may be older than the last edit.
      while (edits(key)?.session.unsaved()) if (!isWaiting() || !(await edits(key)?.saving.run())) return false;
    }
    const ends = [...unsaved, ...underway].flatMap((key) => [edits(key)?.saving.ended(), edits(key)?.exporting.ended()]);
    return !(await Promise.all(ends)).includes(false);
  };
  let question: { photos: readonly PhotoKey[]; answer: Promise<boolean> } | undefined;

  const mayLeave = async (photos: readonly PhotoKey[]): Promise<boolean> => {
    const { unsaved, underway, all } = lost(photos);
    if (!all.length) return true;
    // Two ways out at once ask once. An answer about one photo says nothing about another one.
    if (question) {
      const { photos: asked, answer } = question;
      if (all.every((key) => asked.includes(key))) return answer;
      await answer;
      return mayLeave(photos);
    }
    const [first] = unsaved;
    const named = (photos: readonly PhotoKey[]) => ({ count: photos.length, name: photos[0] && nameOf(photos[0]) });
    const asked =
      first && canSave()
        ? askToSaveFirst(
            {
              t,
              photos: unsaved,
              text: [t().saveFirstText(named(unsaved)), underway.length && t().discardStops(named(underway))].filter(Boolean).join(" "),
              pictures: { find, thumbs },
              store: (isWaiting) => store(unsaved, underway, isWaiting),
            },
            locale(),
          )
        : confirm(
            unsaved.length
              ? {
                  title: t().discard,
                  description: [t().discardText(words(unsaved)), underway.length && t().stopsAsWell(words(underway))]
                    .filter(Boolean)
                    .join(" "),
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
          );
    const answer = asked.finally(() => {
      question = undefined;
    });
    question = { photos: all, answer };
    return answer;
  };
  protectUnsavedInput({ dirty: () => lost(keys()).all.length > 0, confirm: () => mayLeave(keys()) });
  return mayLeave;
};
