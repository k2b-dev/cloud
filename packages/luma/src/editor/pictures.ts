import { announce } from "@k2b/ui/v2";
import { batch, createEffect, createMemo, createRoot, createSignal, getOwner, on, onCleanup, onMount, untrack } from "solid-js";
import { LumaError } from "../error";
import { openPhoto, reopenPhoto } from "../photo";
import { ownFormat, type SavedPhoto } from "../save";
import { createEdits, type Edits } from "./edits";
import type { FailureCode } from "./errors";
import { createLeave } from "./leave";
import type { EditorMessages } from "./messages";
import type { EditorArea } from "./model";
import { painted } from "./painted";
import { createThumbs } from "./thumbs";

/** One photo of the caller. The editor tells photos apart by their `source`. */
export type EditorPhoto = {
  source: Blob;
  /** Name of the photo, to be shown. */
  name?: string;
  /**
   * The media type of the chosen file, where `source` is a picture that the caller made from it, such as a decoded HEIC
   * photo. The editor then offers and names formats as it does for the file itself.
   */
  originalType?: string;
};
/**
 * Takes a finished file. The editor waits for it, and keeps the edits when it rejects. Resolve to `"started"` where nothing
 * says whether the file arrived, as after a download: the editor then says that the download was started, never that the
 * file was saved.
 */
export type SavePhoto = (saved: SavedPhoto, options: { photo: EditorPhoto; signal: AbortSignal }) => unknown;

type Shown = {
  /** The photo that the person chose. */
  source?: Blob;
  /** What the editor shows: this photo, or the one before it for as long as this one is being opened. */
  edits?: Edits;
  opening?: boolean;
  failure?: FailureCode;
};
type Kept = { edits: Edits; dispose: () => void };

/**
 * All photos of the editor, and which one is open. Each photo keeps its edits while another one is open, and a save goes on.
 * Only the open photo has its pixels in the memory. When the caller takes a photo away, the person is asked first if
 * something would be lost.
 */
export const createPictures = (
  options: { photos: () => readonly EditorPhoto[]; onSave: SavePhoto; onKept: (photos: readonly EditorPhoto[]) => void },
  t: () => EditorMessages,
) => {
  const owner = getOwner();
  const given = createMemo(() => options.photos().filter(({ source }, at, all) => all.findIndex((one) => one.source === source) === at));
  const [photos, setPhotos] = createSignal<readonly EditorPhoto[]>(untrack(given));
  const [kept, setKept] = createSignal<ReadonlyMap<Blob, Kept>>(new Map());
  const [shown, setShown] = createSignal<Shown>({ source: untrack(photos)[0]?.source, opening: true });
  const area = createSignal<EditorArea>("adjust");
  let running = new AbortController();

  const edits = (source: Blob | undefined) => (source ? kept().get(source)?.edits : undefined);
  const sources = createMemo(() => photos().map(({ source }) => source));
  const find = (source: Blob) => photos().find((photo) => photo.source === source);
  const nameOf = (source: Blob) => find(source)?.name || t().picture(sources().indexOf(source) + 1);
  const mayLeave = createLeave({ sources, edits, nameOf }, t);

  /** The edits outlive the view of their photo, so they have a root of their own. */
  const keep = async (source: Blob, signal: AbortSignal) => {
    const photo = await openPhoto(source, signal);
    photo.type = find(source)?.originalType ?? photo.type;
    // Known before the photo is shown, so that the editor never names another format than the one it saves.
    const format = await ownFormat(photo);
    if (signal.aborted) return photo.close();
    createRoot((dispose) => {
      const isOpen = () => shown().source === source;
      const edits = createEdits(photo, {
        format,
        onSave: (saved, { signal }) => options.onSave(saved, { photo: find(source) ?? { source }, signal }),
        isExporting: () => isOpen() && area[0]() === "export",
      });
      const { saving } = edits;
      createEffect(on(saving.running, (running) => running && isOpen() && announce(t().saving), { defer: true }));
      const arrived = () => {
        const name = nameOf(source);
        if (saving.started()) return isOpen() ? t().started : t().startedOther({ name });
        return isOpen() ? t().saved : t().savedOther({ name });
      };
      createEffect(on(saving.done, (done) => done && announce(arrived()), { defer: true }));
      setKept((kept) => new Map(kept).set(source, { edits, dispose }));
    }, owner);
  };

  const open = async (source: Blob | undefined) => {
    running.abort();
    running = new AbortController();
    const { signal } = running;
    // Until the next photo is there, the one before stays in sight, unless the caller took it away.
    const before = shown().edits;
    const still = before && edits(before.photo.file) === before ? before : undefined;
    const known = edits(source);
    if (!source) return void setShown({});
    // The person came back before another photo was open.
    if (known && known === still) return void setShown({ source, edits: known });
    setShown({ source, edits: still, opening: true });
    try {
      // WebKit holds the page while it reads a large photo, so the page says first that it opens one.
      await painted();
      if (known) await reopenPhoto(known.photo, signal);
      else await keep(source, signal);
      if (signal.aborted) return edits(source)?.photo.close();
      setShown({ source, edits: edits(source) });
      if (sources().length > 1)
        announce(t().opened({ name: nameOf(source), place: sources().indexOf(source) + 1, total: sources().length }));
    } catch (error) {
      if (signal.aborted) return;
      setShown({ source, failure: error instanceof LumaError ? error.code : "unknown" });
      if (!(error instanceof LumaError)) throw error;
    }
  };

  /** Goes on with the photos that the caller has now. */
  const follow = (next: readonly EditorPhoto[]) => {
    const has = (source: Blob | undefined) => next.some((photo) => photo.source === source);
    const gone = [...kept()].filter(([source]) => !has(source));
    const { source } = shown();
    const at = sources().findIndex((other) => other === source);
    const neighbor = [...sources().slice(at + 1), ...sources().slice(0, Math.max(at, 0)).reverse()].find(has);
    batch(() => {
      setPhotos(next);
      setKept((kept) => new Map([...kept].filter(([source]) => has(source))));
      // The one in sight while another one is being opened.
      if (shown().edits && !has(shown().edits?.photo.file)) setShown((shown) => ({ ...shown, edits: undefined }));
      if (!has(source)) {
        area[1]("adjust");
        void open(neighbor ?? next[0]?.source);
      }
    });
    for (const [, { dispose }] of gone) dispose();
  };
  createEffect(
    on(
      given,
      async (next) => {
        const agreed = await mayLeave(sources().filter((source) => !next.some((photo) => photo.source === source)));
        // A newer list, also from while the question was open, has its own turn.
        if (running.signal.aborted || next !== given()) return;
        if (agreed) follow(next);
        else options.onKept(photos());
      },
      { defer: true },
    ),
  );
  onMount(() => open(shown().source));
  onCleanup(() => {
    running.abort();
    for (const { dispose } of kept().values()) dispose();
  });

  return {
    /** The files of all photos, in the order of the caller. */
    sources,
    shown,
    edits,
    nameOf,
    /** Opens another photo. The one before keeps its edits. */
    choose: (source: Blob) => {
      if (source !== shown().source) void open(source);
    },
    retry: () => open(shown().source),
    /** Asks before a person loses something by leaving, whichever photo it belongs to. */
    mayLeave: () => mayLeave(sources()),
    /** Photos that could not be saved, apart from the open one, which says so itself. */
    missed: createMemo(() => sources().filter((source) => source !== shown().source && edits(source)?.saving.failure())),
    /** Photos apart from the open one with a text whose chosen font could not be loaded, until the person has read it. */
    withoutFont: createMemo(() =>
      sources().filter((source) => {
        const { fonts, saving } = edits(source) ?? {};
        return source !== shown().source && fonts?.missing().length && !fonts.read() && !saving?.failure();
      }),
    ),
    /** The tools that are open. They stay when the person goes to another photo. */
    area,
    thumbs: createThumbs(() => !shown().opening),
  };
};
export type Pictures = ReturnType<typeof createPictures>;
