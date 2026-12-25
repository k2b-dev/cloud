import { createEffect, createSignal, on, onCleanup, onMount } from "solid-js";
import { LumaError } from "../error";
import { openPhoto, type Photo } from "../photo";
import type { FailureCode } from "./errors";
import { painted } from "./painted";

type Shown = { source: Blob; photo?: Photo; failure?: FailureCode };

/**
 * The photo that the editor shows. When the caller hands over another one, unsaved edits are asked about first. If the
 * person keeps them, the photo stays, and the caller hears which one that is.
 */
export const createOpening = (source: () => Blob, mayLeave: () => Promise<boolean>, onSourceKept: (source: Blob) => void) => {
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
      if (signal.aborted) photo.close();
      else setShown({ source, photo });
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
