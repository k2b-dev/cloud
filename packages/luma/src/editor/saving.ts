import { batch, createSignal, onCleanup } from "solid-js";
import { LumaError } from "../error";
import type { Photo } from "../photo";
import { type SavedPhoto, savePhoto } from "../save";
import type { EditState } from "../state";
import type { FailureCode } from "./errors";
import type { Output, OutputSettings } from "./outputSettings";
import { painted } from "./painted";
import type { Session } from "./session";

export type SaveFailure =
  /** The picture could not be made. `maxEdge` is a smaller size to offer. */
  | { code: FailureCode; maxEdge?: number }
  /** The caller did not take the file. */
  | { code: "refused"; reason: string };

/** Takes the finished file. The editor waits for it, and keeps the edits when it rejects. */
export type SaveHandler = (saved: SavedPhoto, options: { signal: AbortSignal }) => unknown;

/** The button says for at least this long that it saves, so that a small photo does not only flicker. */
const shownFor = 500;
const wait = (time: number) => new Promise((resolve) => setTimeout(resolve, time));

/** Makes the file and hands it to the caller, once at a time. */
export const createSaving = (photo: Photo, session: Session, output: Output, onSave: SaveHandler) => {
  const { settings } = output;
  const [running, setRunning] = createSignal(false);
  /** From the press until the caller has the file. The button stays busy a little longer. */
  const [underway, setUnderway] = createSignal(false);
  const [failure, setFailure] = createSignal<SaveFailure>();
  const [saved, setSaved] = createSignal<{ step: ReturnType<Session["step"]>; file: string }>();
  const stop = new AbortController();
  onCleanup(() => stop.abort());

  const make = async (state: EditState, options: OutputSettings): Promise<SaveFailure | undefined> => {
    const { signal } = stop;
    let picture: SavedPhoto;
    try {
      picture = await savePhoto(photo, state, { ...options, format: options.format ?? output.own, signal });
    } catch (error) {
      if (error instanceof LumaError) return { code: error.code, maxEdge: error.maxEdge };
      if (!signal.aborted) reportError(error);
      return { code: "unknown" };
    }
    try {
      await onSave(picture, { signal });
      return undefined;
    } catch (error) {
      return { code: "refused", reason: error instanceof Error ? error.message : "" };
    }
  };
  /** Whether the caller has the picture exactly as it is shown and with the present settings. */
  const done = () => !output.edge.isWrong() && saved()?.step === session.step() && saved()?.file === output.file() && !session.moving();

  /** `maxEdge` is the smaller size that the person agreed to, for this file only. */
  const save = async (maxEdge?: number) => {
    if (running()) return;
    session.settle();
    if (!output.ready() || done()) return;
    const step = session.step();
    const chosen = settings();
    const file = output.file();
    setFailure(undefined);
    setRunning(true);
    setUnderway(true);
    // WebKit holds the page while it reads a large photo. Without this, it would hold back the message as well.
    const start = performance.now();
    await painted();
    const failure = await make(step.state, maxEdge ? { ...chosen, maxEdge } : chosen);
    if (stop.signal.aborted) return;
    batch(() => {
      setUnderway(false);
      if (failure) return;
      session.markSaved(step);
      setSaved({ step, file });
    });
    // A press from the time when the page was held arrives only now, and must still find the button busy.
    await Promise.all([painted(), wait(shownFor - (performance.now() - start))]);
    // Together, because the message offers another try.
    batch(() => {
      setFailure(failure);
      setRunning(false);
    });
  };
  return { save, running, underway, failure, done };
};
export type Saving = ReturnType<typeof createSaving>;
