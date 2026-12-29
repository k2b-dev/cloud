import { batch, createEffect, createSignal, onCleanup } from "solid-js";
import { LumaError } from "../error";
import type { Photo } from "../photo";
import { type SavedPhoto, type SaveOptions, savePhoto } from "../save";
import type { EditState } from "../state";
import type { ChosenFonts } from "./chosenFonts";
import type { FailureCode } from "./errors";
import { painted } from "./painted";
import type { Session } from "./session";

export type SaveFailure =
  /** The picture could not be made. `maxEdge` is a smaller size to offer. */
  | { code: FailureCode; maxEdge?: number }
  /** A font that the person chose could not be loaded, so the picture would not be what they want. */
  | { code: "no-font" }
  /** The file did not get to where it should be. */
  | { code: "refused"; reason: string };

/** The file as it would be made now. */
type Plan = {
  options: Omit<SaveOptions, "signal">;
  /** Brings the finished file to its place. `"started"` is a download, of which nothing says whether it arrived. */
  hand: (picture: SavedPhoto, signal: AbortSignal) => Promise<"arrived" | "started">;
};
/** One way out of the editor: the caller stores the photo, or the person gets a file. */
export type Way = {
  plan: () => Plan;
  /** Says which file the plan makes, beside the edits. Nothing, while the settings cannot be used as they stand. */
  file: () => string | undefined;
  /** Whether there is something to do. If not, it may show why. */
  ready: () => boolean;
  /** Whether the file has no settings that the person chose. */
  isUsual: () => boolean;
  /** Whether the edits are saved once the file has arrived. */
  isSave: () => boolean;
};

type Try = { step: ReturnType<Session["step"]>; file: string | undefined };

/** The button says for at least this long that it is busy, so that a small photo does not only flicker. */
const shownFor = 500;
const wait = (time: number) => new Promise((resolve) => setTimeout(resolve, time));

/**
 * Makes the file and brings it out, once at a time. A save and an export of the same photo do not stop each other. Each says
 * that it is busy from its press on, and they take turns with the memory, as everything does that reads a full photo.
 */
export const createHandover = (photo: Photo, { session, fonts }: { session: Session; fonts: ChosenFonts }, way: Way) => {
  const [running, setRunning] = createSignal(false);
  /** From the press until the file is out, or the person can read why it is not. The button stays busy a little longer. */
  const [underway, setUnderway] = createSignal(false);
  /** The try that failed last, with what it should have brought out. */
  const [failed, setFailed] = createSignal<Try & { failure: SaveFailure }>();
  const [last, setLast] = createSignal<Try & { started: boolean }>();
  const stop = new AbortController();
  onCleanup(() => stop.abort());

  const make = async (state: EditState, { options, hand }: Plan): Promise<SaveFailure | { started: boolean }> => {
    const { signal } = stop;
    let picture: SavedPhoto;
    try {
      picture = await savePhoto(photo, state, { ...options, signal });
    } catch (error) {
      if (error instanceof LumaError) return { code: error.code, maxEdge: error.maxEdge };
      if (!signal.aborted) reportError(error);
      return { code: "unknown" };
    }
    try {
      return { started: (await hand(picture, signal)) === "started" };
    } catch (error) {
      return { code: "refused", reason: error instanceof Error ? error.message : "" };
    }
  };
  /** Whether the picture is out exactly as it is shown and with the present settings. */
  const done = () => way.file() !== undefined && last()?.step === session.step() && last()?.file === way.file() && !session.moving();

  /** Whether that picture was handed over without a word about its arrival. */
  const started = () => done() && last()?.started === true;

  /**
   * Whether nothing of a try that failed is left to do: the picture is out as it is shown, or the person went back to a photo
   * without edits and without settings of their own. A try of just that photo still counts.
   */
  const isOver = ({ step, file }: Try) =>
    done() || (!session.unsaved() && way.isUsual() && (session.step() !== step || way.file() !== file));
  createEffect(() => {
    const last = failed();
    if (!last) return;
    const isLoaded = last.failure.code === "no-font" && !fonts.missing().length;
    if (isLoaded || isOver(last)) setFailed(undefined);
  });

  const attempt = async (): Promise<boolean> => {
    session.settle();
    if (!way.ready()) return false;
    // Also when this file is out already, from before the try that failed.
    setFailed(undefined);
    // A download that was only started may not have arrived, so another press makes it again.
    if (done() && !started()) return true;
    setRunning(true);
    setUnderway(true);
    const hasFonts = await fonts.arrived();
    const step = session.step();
    const file = way.file();
    const plan = way.plan();
    // WebKit holds the page while it reads a large photo. Without this, it would hold back the message as well.
    const start = performance.now();
    await painted();
    const made = hasFonts ? await make(step.state, plan) : ({ code: "no-font" } as const);
    if (stop.signal.aborted) return false;
    const failure = "code" in made ? made : undefined;
    batch(() => {
      if ("code" in made) return;
      setUnderway(false);
      // A started download counts as saved where nothing else can: nothing more can be learned about it.
      if (way.isSave()) session.markSaved(step);
      setLast({ step, file, started: made.started });
    });
    // A press from the time when the page was held arrives only now, and must still find the button busy.
    await Promise.all([painted(), wait(shownFor - (performance.now() - start))]);
    // Together, because the message offers another try.
    batch(() => {
      setUnderway(false);
      setFailed(failure && !isOver({ step, file }) ? { failure, step, file } : undefined);
      setRunning(false);
    });
    return failed() === undefined;
  };
  /** The try that runs. */
  let current: Promise<boolean> | undefined;
  /** Whether the file got out. While one is on its way, another press makes no second file and waits for the same. */
  const run = (): Promise<boolean> => {
    current ??= attempt().finally(() => {
      current = undefined;
    });
    return current;
  };
  return {
    run,
    /** Waits for the file that is on its way, if there is one, and says whether it got out. */
    ended: async () => (await current) ?? true,
    running,
    underway,
    /** Why the last try failed, as long as something of it is left to do. */
    failure: () => failed()?.failure,
    /** The person has read about the failure. Edits stay marked as unsaved. */
    dismiss: () => setFailed(undefined),
    done,
    started,
    /** Whether the edits are saved by it. An export is no save where the caller can save. */
    isSave: way.isSave,
  };
};
export type Handover = ReturnType<typeof createHandover>;
