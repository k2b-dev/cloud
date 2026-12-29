import { batch, createEffect, createSignal, onCleanup } from "solid-js";
import { LumaError } from "../error";
import { drawThumbnail } from "../photo";

/** Longest side of a small picture on the page. */
const side = 44;

/**
 * The small pictures of the strip. Each one needs the full photo for a moment, so they are made one after another, only for
 * photos whose place a person has in sight, and only while the page does not work on a photo that the person waits for.
 * A photo that arrives waits for the one small picture on its way, because two full photos may be too much for the memory.
 */
export const createThumbs = (free: () => boolean) => {
  const made = new WeakMap<Blob, HTMLCanvasElement | "failed">();
  const [version, setVersion] = createSignal(0);
  const [wanted, setWanted] = createSignal<readonly Blob[]>([]);
  const [working, setWorking] = createSignal(false);
  const stop = new AbortController();
  onCleanup(() => stop.abort());

  const make = async (source: Blob) => {
    setWorking(true);
    const canvas = document.createElement("canvas");
    try {
      await drawThumbnail(source, canvas, Math.ceil(side * window.devicePixelRatio), stop.signal);
      made.set(source, canvas);
    } catch (error) {
      if (stop.signal.aborted) return;
      made.set(source, "failed");
      if (!(error instanceof LumaError)) reportError(error);
    }
    batch(() => {
      setVersion((version) => version + 1);
      setWanted((wanted) => wanted.filter((other) => other !== source));
      setWorking(false);
    });
  };
  createEffect(() => {
    const [source] = wanted();
    if (source && free() && !working()) void make(source);
  });

  return {
    /** The small picture, `failed` for a photo that cannot be read, or nothing as long as there is none. */
    of: (source: Blob) => {
      version();
      return made.get(source);
    },
    /** Says that a person has a place of this photo in sight, or no longer. One that failed gets another try each time. */
    see: (source: Blob, inSight: boolean) =>
      setWanted((wanted) => {
        if (inSight) return made.get(source) instanceof HTMLCanvasElement ? wanted : [...wanted, source];
        // The question before leaving shows the same photo as the strip, and only its own place goes.
        const at = wanted.lastIndexOf(source);
        return at < 0 ? wanted : wanted.toSpliced(at, 1);
      }),
  };
};
export type Thumbs = ReturnType<typeof createThumbs>;
