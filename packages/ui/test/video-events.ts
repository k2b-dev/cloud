import { errors, type Page } from "playwright";

/**
 * How a browser can fail to play a renewed video on, forced on the first `play()` at an address that contains `address`:
 * - `refused`: it refuses, as a browser does that lets no sound start by itself;
 * - `stands`: the video counts as playing and its time stands still until it is paused and played again;
 * - `stands-for-good`: the same, for every start until a key is pressed.
 */
type Fault = { kind: "refused" | "stands" | "stands-for-good"; address: string };

/**
 * Notes in `window.videoEvents` what every `<video>` of the page does, with its state at that moment, and names a refused
 * or aborted `play()`. A `play()` during a seek is aborted, as an engine may do. Call it before the page loads.
 */
export const recordVideos = (page: Page, fault?: Fault) =>
  page.addInitScript((fault) => {
    const events: string[] = [];
    const stateOf = (video: HTMLVideoElement) =>
      `paused=${video.paused} ended=${video.ended} seeking=${video.seeking} readyState=${video.readyState} networkState=${video.networkState} ` +
      `currentTime=${video.currentTime.toFixed(3)} error=${video.error?.code ?? "none"} ${video.currentSrc.split("/").at(-1)}`;
    const note = (what: string, video: HTMLVideoElement) => events.push(`${what}: ${stateOf(video)}`);
    Object.assign(window, {
      videoEvents: events,
      videoState: () => [...document.querySelectorAll("video")].map(stateOf).join("\n") || "no video",
    });
    const names = "loadstart emptied abort error loadedmetadata loadeddata canplay play playing pause waiting stalled seeking seeked ended";
    for (const name of names.split(" "))
      document.addEventListener(name, ({ target }) => target instanceof HTMLVideoElement && note(name, target), true);

    let faults = 0;
    let pressed = false;
    document.addEventListener("keydown", ({ target }) => (pressed ||= faults > 0 && target instanceof HTMLVideoElement), true);
    const { play, pause } = HTMLMediaElement.prototype;
    const start = (video: HTMLMediaElement): Promise<void> => {
      if (video.seeking) return Promise.reject(new DOMException("Aborted by the seek", "AbortError"));
      if (!fault || pressed || !video.currentSrc.includes(fault.address)) return play.call(video);
      if (faults++ && fault.kind !== "stands-for-good") return play.call(video);
      if (fault.kind === "refused") return Promise.reject(new DOMException("Refused", "NotAllowedError"));
      // the engine never starts, so the time stands still, and the video says that it plays
      Object.defineProperty(video, "paused", { configurable: true, value: false });
      video.dispatchEvent(new Event("play"));
      return Promise.resolve();
    };
    HTMLMediaElement.prototype.play = function () {
      const started = start(this);
      if (this instanceof HTMLVideoElement) {
        note("play()", this);
        started.catch((error: unknown) => note(`play() ${error instanceof Error ? error.name : error}`, this));
      }
      return started;
    };
    HTMLMediaElement.prototype.pause = function () {
      if (Reflect.getOwnPropertyDescriptor(this, "paused")) {
        Reflect.deleteProperty(this, "paused");
        this.dispatchEvent(new Event("pause"));
      }
      pause.call(this);
    };
  }, fault);

/** `wait`, whose failure tells what the videos of the page did, so that a rare one explains itself. */
export const explained = async <T>(page: Page, what: string, wait: Promise<T>): Promise<T> => {
  try {
    return await wait;
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
    const [state, events] = await page.evaluate(() => {
      const { videoState, videoEvents } = window as unknown as { videoState: () => string; videoEvents: string[] };
      return [videoState(), videoEvents.join("\n")] as const;
    });
    throw new Error(`The video did not get there: ${what}\nNow: ${state}\nBefore:\n${events}`, { cause: error });
  }
};
