/** How often a video that should go on is looked at, in milliseconds. */
const LOOK_MS = 1000;
/** A video that moved this far from where it was started goes on by itself, in seconds. */
const GOES_ON = 0.5;
/** How often a video that stands still is started again before it is left paused. */
const RESTARTS = 3;

/** Whether the browser already holds what comes next, so the video does not wait for the network. */
const holdsMore = ({ buffered, currentTime, duration }: HTMLVideoElement) => {
  for (let range = 0; range < buffered.length; range++)
    if (buffered.start(range) <= currentTime + 0.1 && buffered.end(range) >= Math.min(currentTime + GOES_ON, duration - 0.1)) return true;
  return false;
};

/**
 * Plays a video on after its address was renewed, and sees that it goes on. Call it once the video shows the point
 * where it continues, not during the seek there: WebKit can then count the video as playing while its time stands
 * still for good, although it holds the whole video. A pause and a new start free it. A video that stands still after
 * that too is paused, and one the browser refuses to play never started, so in both cases its controls offer Play.
 */
export const resumeVideo = (video: HTMLVideoElement) => {
  const play = () =>
    void video.play().catch((error: unknown) => {
      // A new address stops the video without a `pause` event, so the controls of WebKit would go on offering Pause for a
      // video the browser refuses to play. An aborted start had its own event or follows from yet another address.
      if (video.paused && !(error instanceof DOMException && error.name === "AbortError")) video.dispatchEvent(new Event("pause"));
    });
  const from = video.currentTime;
  let last = from;
  let restarts = 0;
  const look = setInterval(() => {
    const now = video.currentTime;
    if (video.paused || !video.isConnected || Math.abs(now - from) >= GOES_ON) return stop();
    const stands = now === last && !video.seeking && holdsMore(video);
    last = now;
    if (!stands) return;
    video.pause();
    if (restarts++ < RESTARTS) play();
    else stop();
  }, LOOK_MS);
  // another address in the same element ends the watch
  const stop = () => {
    clearInterval(look);
    video.removeEventListener("emptied", stop);
  };
  video.addEventListener("emptied", stop);
  play();
};
