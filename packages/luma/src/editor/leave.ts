import { protectUnsavedInput } from "@k2b/ssr/nav";
import { confirm, useLocale } from "@k2b/ui/v2";
import type { Edits } from "./edits";
import { type EditorMessages, wordsOf } from "./messages";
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

/**
 * The one rule for every way out: it asks before something is lost, and resolves to true when the person may leave. Close,
 * Escape, a dialog of the caller and a photo that the caller takes away call it, with the photos that would go. A page
 * change inside the application gets the same question about all of them, and the browser asks with its own words before it
 * leaves the page.
 */
export const createLeave = ({ keys, edits, nameOf, find, thumbs, canSave }: Photos, t: () => EditorMessages) => {
  const locale = useLocale();
  const isUnsaved = (key: PhotoKey) => edits(key)?.session.unsaved() === true;
  /** Whether a save of this photo runs, or an export that is no save because the caller can store the photo. */
  const isUnderway = (key: PhotoKey, isSave: boolean) => {
    const own = edits(key);
    return own !== undefined && [own.saving, own.exporting].some((way) => way.underway() && way.isSave() === isSave);
  };
  /** What a person would lose with these photos: edits, a save of a photo without unsaved edits, and a file that is exported. */
  const lost = (photos: readonly PhotoKey[]) => {
    const unsaved = photos.filter(isUnsaved);
    const saving = photos.filter((key) => !isUnsaved(key) && isUnderway(key, true));
    const exporting = photos.filter((key) => isUnderway(key, false));
    return { unsaved, saving, exporting, all: [...new Set([...unsaved, ...saving, ...exporting])] };
  };
  /** So many photos, and with one of several its name. */
  const words = (photos: readonly PhotoKey[]) => ({
    count: photos.length,
    name: keys().length > 1 && photos[0] ? nameOf(photos[0]) : undefined,
  });
  /**
   * Stores the photos of a question one after another, because a full photo needs much memory. The end of a save can leave a
   * photo unsaved that was not before, so it looks at all of them again after each step, and is done only once nothing of them
   * is unsaved, being stored, or being exported. What runs already is waited for and not made again. It ends with the first
   * failure: the editor says why, and the others keep their edits.
   */
  const store = async (photos: readonly PhotoKey[], isWaiting: () => boolean) => {
    const failures = () => photos.flatMap((key) => [edits(key)?.saving.failure(), edits(key)?.exporting.failure()]);
    // Another try is for those from before the question.
    const before = new Set(failures());
    while (failures().every((failure) => !failure || before.has(failure))) {
      const { unsaved, saving, exporting, all } = lost(photos);
      if (!all.length) return true;
      if (!isWaiting()) return false;
      const [next, stored, exported] = [unsaved, saving, exporting].map(([key]) => (key === undefined ? undefined : edits(key)));
      if (!(await (next?.saving.run() ?? stored?.saving.ended() ?? exported?.exporting.ended()))) return false;
    }
    return false;
  };
  let question: { photos: readonly PhotoKey[]; answer: Promise<boolean> } | undefined;

  const mayLeave = async (photos: readonly PhotoKey[]): Promise<boolean> => {
    const { unsaved, saving, exporting, all } = lost(photos);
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
    const [saves, exports] = [wordsOf(t(), true), wordsOf(t(), false)];
    // Without unsaved edits, the question is about the save, and only where none runs about the export.
    const stop = saving.length ? saves : exports;
    const sentences = (...parts: (string | false)[]) => parts.filter(Boolean).join(" ");
    const asked =
      first && canSave()
        ? askToSaveFirst(
            {
              t,
              photos: unsaved,
              text: sentences(
                t().saveFirstText(named(unsaved)),
                saving.length > 0 && saves.discardStops(named(saving)),
                exporting.length > 0 && exports.discardStops(named(exporting)),
              ),
              pictures: { find, thumbs },
              store: (isWaiting) => store(photos, isWaiting),
            },
            locale(),
          )
        : confirm(
            unsaved.length
              ? {
                  title: t().discard,
                  description: sentences(t().discardText(words(unsaved)), saving.length > 0 && saves.stopsAsWell(words(saving))),
                  confirm: t().discardConfirm,
                  cancel: t().discardCancel,
                  danger: true,
                }
              : {
                  title: stop.stop,
                  description: sentences(
                    stop.stopText(words(saving.length ? saving : exporting)),
                    saving.length > 0 && exporting.length > 0 && exports.stopsAsWell(words(exporting)),
                  ),
                  confirm: stop.stopConfirm,
                  cancel: stop.stopCancel,
                  danger: true,
                },
          );
    const answer = asked
      .finally(() => {
        question = undefined;
      })
      // A save that ended behind the question may have left a photo unsaved, which this answer does not cover.
      .then((isAgreed) => (isAgreed && lost(photos).unsaved.some((key) => !unsaved.includes(key)) ? mayLeave(photos) : isAgreed));
    question = { photos: all, answer };
    return answer;
  };
  protectUnsavedInput({ dirty: () => lost(keys()).all.length > 0, confirm: () => mayLeave(keys()) });
  return mayLeave;
};
