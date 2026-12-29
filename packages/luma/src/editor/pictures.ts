import { announce } from "@k2b/ui/v2";
import { batch, createEffect, createMemo, createRoot, createSignal, getOwner, on, onCleanup, onMount, untrack } from "solid-js";
import { openPhoto, reopenPhoto } from "../photo";
import { ownFormat, type SavedPhoto } from "../save";
import { createEdits, type Edits } from "./edits";
import { type FailureCode, failureOf } from "./errors";
import { nameAs } from "./fileName";
import { createLeave } from "./leave";
import { type EditorMessages, wordsOf } from "./messages";
import type { EditorArea } from "./model";
import { painted } from "./painted";
import { type EditorPhoto, fileOf, keyOf, type PhotoKey } from "./photos";
import { createStandIn, keptStandIn, type StandIn } from "./standIn";
import { createThumbs } from "./thumbs";

/** A photo with its edits, ready to be stored. */
export type StoredPhoto = SavedPhoto & {
  /**
   * The name of the photo. Where no browser can write its format, such as HEIC, `blob` has another type, and the name ends with
   * that one: `IMG_1.heic` is `IMG_1.jpg`.
   */
  name: string;
};
/** Stores a photo. The editor waits for it, and keeps the edits when it rejects. */
export type SavePhoto = (saved: StoredPhoto, options: { photo: EditorPhoto; signal: AbortSignal }) => unknown;

type Shown = {
  /** The photo that the person chose. */
  key?: PhotoKey;
  /** What the editor shows: this photo, or the one before it for as long as this one is being opened. */
  edits?: Edits;
  /** What the editor shows instead while it loads this photo. It may take long, so nothing of the one before stays. */
  standIn?: StandIn & { dispose: () => void };
  opening?: boolean;
  failure?: FailureCode;
};
type Kept = { edits: Edits; dispose: () => void };

/** Whether nothing of a photo would be missing if it were opened anew: no step to undo, no setting, and nothing on its way. */
const isUntouched = ({ session, output, saving, exporting }: Edits) =>
  !session.canUndo() &&
  !session.canRedo() &&
  output.isUsual() &&
  output.settings().format === undefined &&
  output.size.choice() === "original" &&
  [saving, exporting].every((way) => !way.running() && !way.failure());

/**
 * All photos of the editor, and which one is open. Each photo keeps its edits while another one is open, and a save goes on.
 * Only the open photo has its pixels in the memory. When the caller takes a photo away, the person is asked first if
 * something would be lost.
 *
 * Edits belong to the file that they were made on: after a save, the caller may deliver another one for the same photo. So
 * a photo keeps its file for as long as it has edits, and one without any gives it back and is loaded again.
 */
export const createPictures = (
  options: {
    photos: () => readonly EditorPhoto[];
    first: () => PhotoKey | undefined;
    /** The way to save, if the caller has one. */
    onSave: () => SavePhoto | undefined;
    onKept: (photos: readonly EditorPhoto[]) => void;
  },
  t: () => EditorMessages,
) => {
  const owner = getOwner();
  const given = createMemo(() => {
    const known = new Set<PhotoKey>();
    return options.photos().filter((photo) => !known.has(keyOf(photo)) && known.add(keyOf(photo)));
  });
  const [photos, setPhotos] = createSignal<readonly EditorPhoto[]>(untrack(given));
  const places = createMemo(() => new Map(photos().map((photo, at) => [keyOf(photo), at])));
  const keys = createMemo(() => [...places().keys()]);
  const [kept, setKept] = createSignal<ReadonlyMap<PhotoKey, Kept>>(new Map());
  /** The photo to begin with. */
  const firstOf = (photos: readonly EditorPhoto[]) => {
    const first = photos.find((photo) => keyOf(photo) === options.first()) ?? photos[0];
    return first && keyOf(first);
  };
  const [shown, setShown] = createSignal<Shown>({ key: untrack(() => firstOf(photos())), opening: true });
  const area = createSignal<EditorArea>("adjust");
  /** Whether the file of the chosen photo is on its way. That takes no work of this page, however long it lasts. */
  const [isLoading, setLoading] = createSignal(false);
  let running = new AbortController();

  const show = (next: Shown) => {
    const { standIn } = shown();
    setShown(next);
    if (standIn !== next.standIn) standIn?.dispose();
  };
  const edits = (key: PhotoKey | undefined) => (key === undefined ? undefined : kept().get(key)?.edits);
  const isKept = (edits: Edits) => [...kept().values()].some((one) => one.edits === edits);
  /** The place of a photo among all of them, from 0, or -1. */
  const placeOf = (key: PhotoKey | undefined) => (key === undefined ? -1 : (places().get(key) ?? -1));
  const find = (key: PhotoKey | undefined) => photos()[placeOf(key)];
  const nameOf = (key: PhotoKey) => find(key)?.name || t().picture(placeOf(key) + 1);
  const canSave = () => options.onSave() !== undefined;
  const thumbs = createThumbs(() => !shown().opening || isLoading());
  const mayLeave = createLeave({ keys, edits, nameOf, find, thumbs, canSave }, t);

  /** The edits outlive the view of their photo, so they have a root of their own. */
  const keep = async (given: EditorPhoto, signal: AbortSignal) => {
    const key = keyOf(given);
    // WebKit holds the page while it reads a large photo, so the page says first that it opens one.
    const [{ source, originalType }] = await Promise.all([fileOf(given, signal), painted()]);
    // After an abort, another photo has its turn.
    if (!signal.aborted) setLoading(false);
    const photo = await openPhoto(source, signal);
    photo.type = originalType ?? photo.type;
    // Known before the photo is shown, so that the editor never names another format than the one it saves.
    const format = await ownFormat(photo);
    if (signal.aborted) return photo.close();
    createRoot((dispose) => {
      const isOpen = () => shown().key === key;
      const edits = createEdits(
        photo,
        {
          format,
          name: () => nameOf(key),
          canSave,
          store: (picture, { isConverted, signal }) => {
            const photo = find(key) ?? given;
            // A name that is there stays as it is, whatever it ends with, as long as the format does.
            const name = photo.name && !isConverted ? photo.name : nameAs(nameOf(key), picture.blob.type);
            return options.onSave()?.({ ...picture, name }, { photo, signal });
          },
          isExporting: () => isOpen() && area[0]() === "export",
        },
        t,
      );
      for (const way of [edits.saving, edits.exporting]) {
        const words = () => wordsOf(t(), way.isSave());
        createEffect(on(way.running, (running) => running && isOpen() && announce(words().running), { defer: true }));
        const arrived = () => {
          const name = nameOf(key);
          if (way.started()) return isOpen() ? t().started : t().startedOther({ name });
          return isOpen() ? words().done : words().doneOther({ name });
        };
        createEffect(on(way.done, (done) => done && announce(arrived()), { defer: true }));
      }
      setKept((kept) => new Map(kept).set(key, { edits, dispose }));
    }, owner);
  };
  /** Forgets everything about these photos. The result ends it, for when nothing shows them any more. */
  const forget = (which: (key: PhotoKey, edits: Edits) => boolean) => {
    const gone = [...kept()].filter(([key, { edits }]) => which(key, edits));
    const left = new Map(kept());
    for (const [key] of gone) left.delete(key);
    if (gone.length) setKept(left);
    return () => {
      for (const [, { dispose }] of gone) dispose();
    };
  };

  /** What stands there until a photo is open, where nothing else may stay in sight. */
  const standInFor = (photo: EditorPhoto, known: Edits | undefined, still: Edits | undefined): Shown["standIn"] => {
    if (known && still) return undefined;
    if (known) {
      const isAsGiven = !photo.source && isUntouched(known);
      return { ...keptStandIn(known, isAsGiven ? photo.thumbnail : undefined), dispose: () => {} };
    }
    return photo.source ? undefined : createRoot((dispose) => ({ ...createStandIn(photo, canSave, t), dispose }), owner);
  };

  const open = async (key: PhotoKey | undefined) => {
    running.abort();
    running = new AbortController();
    const { signal } = running;
    const photo = find(key);
    if (key === undefined || !photo) return show({});
    // Until the next photo is there, the one before stays in sight, unless the caller took it away or the next one loads.
    const before = shown().edits;
    const still = before && isKept(before) ? before : undefined;
    const known = edits(key);
    // The person came back before another photo was open.
    if (known && known === still) return show({ key, edits: known });
    const standIn = standInFor(photo, known, still);
    batch(() => {
      setLoading(!known && !photo.source);
      show({ key, edits: standIn ? undefined : still, standIn, opening: true });
    });
    try {
      if (known) {
        await painted();
        await reopenPhoto(known.photo, signal);
      } else await keep(photo, signal);
      if (signal.aborted) return edits(key)?.photo.close();
      show({ key, edits: edits(key) });
      // Not before this one is there: the person may go back to the one before without loading it again.
      forget((other, edits) => typeof other === "string" && other !== key && isUntouched(edits))();
      if (keys().length > 1) announce(t().opened({ name: nameOf(key), place: placeOf(key) + 1, total: keys().length }));
    } catch (error) {
      if (signal.aborted) return;
      const failure = failureOf(error);
      show({ key, failure });
      if (failure === "unknown") throw error;
    }
  };

  /** Goes on with the photos that the caller has now. */
  const follow = (next: readonly EditorPhoto[]) => {
    const left = new Set(next.map(keyOf));
    const has = (key: PhotoKey | undefined) => key !== undefined && left.has(key);
    const { key } = shown();
    const at = placeOf(key);
    const neighbor = [...keys().slice(at + 1), ...keys().slice(0, Math.max(at, 0)).reverse()].find(has);
    const end = batch(() => {
      setPhotos(next);
      const end = forget((key) => !has(key));
      // The one in sight while another one is being opened.
      const { edits } = shown();
      if (edits && !isKept(edits)) setShown((shown) => ({ ...shown, edits: undefined }));
      if (!has(key)) {
        area[1]("adjust");
        void open(neighbor ?? firstOf(next));
      }
      return end;
    });
    end();
  };
  createEffect(
    on(
      given,
      async (next) => {
        const left = new Set(next.map(keyOf));
        const agreed = await mayLeave(keys().filter((key) => !left.has(key)));
        // A newer list, also from while the question was open, has its own turn.
        if (running.signal.aborted || next !== given()) return;
        if (agreed) follow(next);
        else options.onKept(photos());
      },
      { defer: true },
    ),
  );
  onMount(() => open(shown().key));
  onCleanup(() => {
    running.abort();
    shown().standIn?.dispose();
    for (const { dispose } of kept().values()) dispose();
  });

  /** Photos apart from the open one with something to say, in the order of the caller. */
  const others = (says: (edits: Edits) => unknown) =>
    [...kept()].flatMap(([key, { edits }]) => (key !== shown().key && says(edits) ? key : [])).toSorted((a, b) => placeOf(a) - placeOf(b));

  return {
    /** What the editor tells the photos apart by, in the order of the caller. */
    keys,
    placeOf,
    /** What the caller says about a photo. */
    find,
    shown,
    edits,
    nameOf,
    /** Opens another photo. The one before keeps its edits. */
    choose: (key: PhotoKey) => {
      if (key !== shown().key) void open(key);
    },
    retry: () => open(shown().key),
    /** Asks before a person loses something by leaving, whichever photo it belongs to. */
    mayLeave: () => mayLeave(keys()),
    /** Photos that could not be saved, and those that could not be exported, apart from the open one, which says so itself. */
    missed: {
      save: createMemo(() => others((edits) => edits.main().failure())),
      export: createMemo(() => others((edits) => edits.canSave() && edits.exporting.failure())),
    },
    /** Photos apart from the open one with a text whose chosen font could not be loaded, until the person has read it. */
    withoutFont: createMemo(() =>
      others(({ fonts, saving, exporting }) => fonts.missing().length && !fonts.read() && !saving.failure() && !exporting.failure()),
    ),
    /** The tools that are open. They stay when the person goes to another photo. */
    area,
    thumbs,
  };
};
export type Pictures = ReturnType<typeof createPictures>;
