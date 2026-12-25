import { createEffect, createSignal, on, onCleanup, onMount } from "solid-js";
import { LumaError } from "../error";
import { openPhoto, type Photo } from "../photo";
import { ownFormat, type SaveFormat } from "../save";
import type { FailureCode } from "./errors";
import { painted } from "./painted";

type Opened = { photo: Photo; format: SaveFormat };
type Shown = { source: Blob; opened?: Opened; failure?: FailureCode };

/**
 * The photo that the editor shows. When the caller hands over another one, unsaved edits are asked about first. If the
 * person keeps them, the photo stays, and the caller hears which one that is.
 */
export const createOpening = (
  source: () => Blob,
  originalType: () => string | undefined,
  mayLeave: () => Promise<boolean>,
  onSourceKept: (source: Blob) => void,
) => {
  const [shown, setShown] = createSignal<Shown>({ source: source() });
  let running = new AbortController();
  onCleanup(() => running.abort());

  const open = async (source: Blob) => {
    running.abort();
    running = new AbortController();
    const { signal } = running;
    setShown({ source });
    try {
      // WebKit holds the page while it reads a large photo, so the page says first that it opens one.
      await painted();
      const photo = await openPhoto(source, signal);
      photo.type = originalType() ?? photo.type;
      // Known before the photo is shown, so that the editor never names another format than the one it saves.
      const format = await ownFormat(photo);
      if (signal.aborted) photo.close();
      else setShown({ source, opened: { photo, format } });
    } catch (error) {
      if (signal.aborted) return;
      setShown({ source, failure: error instanceof LumaError ? error.code : "unknown" });
      if (!(error instanceof LumaError)) throw error;
    }
  };
  onMount(() => open(source()));
  createEffect(
    on(
      source,
      async (next) => {
        if (next === shown().source) return;
        const agreed = await mayLeave();
        // The caller may have changed its mind while the question was open.
        if (source() === shown().source || running.signal.aborted) return;
        if (agreed) await open(source());
        else onSourceKept(shown().source);
      },
      { defer: true },
    ),
  );

  return { shown, retry: () => open(shown().source) };
};
