import { batch, createEffect, createSignal, onCleanup } from "solid-js";
import { LumaError } from "../error";
import type { Photo } from "../photo";
import { type SavedPhoto, savePhoto } from "../save";
import type { EditState } from "../state";
import type { ChosenFonts } from "./chosenFonts";
import type { FailureCode } from "./errors";
import type { Output, OutputSettings } from "./outputSettings";
import { painted } from "./painted";
import type { Session } from "./session";

export type SaveFailure =
  /** The picture could not be made. `maxEdge` is a smaller size to offer. */
  | { code: FailureCode; maxEdge?: number }
  /** A font that the person chose could not be loaded, so the picture would not be what they want. */
  | { code: "no-font" }
  /** The caller did not take the file. */
  | { code: "refused"; reason: string };

/**
 * Takes the finished file. The editor waits for it, and keeps the edits when it rejects. Resolve to `"started"` where
 * nothing says whether the file arrived, as after a download: the editor then says that the download was started, never
 * that the file was saved.
 */
export type SaveHandler = (saved: SavedPhoto, options: { signal: AbortSignal }) => unknown;

type Try = { step: ReturnType<Session["step"]>; file: string };

/** The button says for at least this long that it saves, so that a small photo does not only flicker. */
const shownFor = 500;
const wait = (time: number) => new Promise((resolve) => setTimeout(resolve, time));

/** Makes the file and hands it to the caller, once at a time. */
export const createSaving = (
  photo: Photo,
  { session, output, fonts }: { session: Session; output: Output; fonts: ChosenFonts },
  onSave: SaveHandler,
) => {
  const { settings } = output;
  const [running, setRunning] = createSignal(false);
  /** From the press until the caller has the file. The button stays busy a little longer. */
  const [underway, setUnderway] = createSignal(false);
  /** The try that failed last, with what it should have saved. */
  const [failed, setFailed] = createSignal<Try & { failure: SaveFailure }>();
  const [saved, setSaved] = createSignal<Try & { started: boolean }>();
  const stop = new AbortController();
  onCleanup(() => stop.abort());

  const make = async (state: EditState, options: OutputSettings): Promise<SaveFailure | { started: boolean }> => {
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
      return { started: (await onSave(picture, { signal })) === "started" };
    } catch (error) {
      return { code: "refused", reason: error instanceof Error ? error.message : "" };
    }
  };
  /** Whether the caller has the picture exactly as it is shown and with the present settings. */
  const done = () => !output.size.isWrong() && saved()?.step === session.step() && saved()?.file === output.file() && !session.moving();

  /** Whether that picture was handed over without a word about its arrival. */
  const started = () => done() && saved()?.started === true;

  /**
   * Whether nothing of a try that failed is left to save: the caller has the picture as it is shown, or the person went back
   * to a photo without edits and without settings of their own. A try of just that photo still counts.
   */
  const isOver = ({ step, file }: Try) =>
    done() || (!session.unsaved() && output.isUsual() && (session.step() !== step || output.file() !== file));
  createEffect(() => {
    const last = failed();
    if (!last) return;
    const isLoaded = last.failure.code === "no-font" && !fonts.missing().length;
    if (isLoaded || isOver(last)) setFailed(undefined);
  });

  const save = async () => {
    if (running()) return;
    session.settle();
    if (!output.ready()) return;
    // Also when the caller has this file already, from before the save that failed.
    setFailed(undefined);
    // A download that was only started may not have arrived, so another press makes it again.
    if (done() && !started()) return;
    setRunning(true);
    setUnderway(true);
    const hasFonts = await fonts.arrived();
    const step = session.step();
    const chosen = settings();
    const file = output.file();
    // WebKit holds the page while it reads a large photo. Without this, it would hold back the message as well.
    const start = performance.now();
    await painted();
    const made = hasFonts ? await make(step.state, chosen) : ({ code: "no-font" } as const);
    if (stop.signal.aborted) return;
    const failure = "code" in made ? made : undefined;
    batch(() => {
      setUnderway(false);
      if ("code" in made) return;
      // A started download counts as saved: nothing more can be learned about it.
      session.markSaved(step);
      setSaved({ step, file, started: made.started });
    });
    // A press from the time when the page was held arrives only now, and must still find the button busy.
    await Promise.all([painted(), wait(shownFor - (performance.now() - start))]);
    // Together, because the message offers another try.
    batch(() => {
      setFailed(failure && !isOver({ step, file }) ? { failure, step, file } : undefined);
      setRunning(false);
    });
  };
  return {
    save,
    running,
    underway,
    /** Why the last try failed, as long as something of it is left to save. */
    failure: () => failed()?.failure,
    /** The person has read about the failure. Edits stay marked as unsaved. */
    dismiss: () => setFailed(undefined),
    done,
    started,
  };
};
export type Saving = ReturnType<typeof createSaving>;
