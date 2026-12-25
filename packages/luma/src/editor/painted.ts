/** A page that is shown but gets no frames for this long, such as in a frame outside the window, does not wait forever. */
const longest = 3000;

/**
 * Resolves when everything that the page shows by now is on the screen. An animation frame alone is not enough: it runs
 * before the browser paints, and work that starts in it would hold back the very picture that announces the work. A
 * slow device may need long for its first frame, so only a page that nobody sees goes on without one.
 */
export const painted = (): Promise<void> =>
  new Promise((resolve) => {
    if (document.hidden) return resolve();
    const done = () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", done);
      resolve();
    };
    const timer = setTimeout(done, longest);
    // The second frame begins when the first one is on its way to the screen.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setTimeout(done, 0));
    });
    document.addEventListener("visibilitychange", done);
  });
