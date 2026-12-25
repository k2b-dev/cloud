/** Without a frame for this long, the page is not visible, and nobody waits for a picture. */
const hiddenAfter = 250;

/**
 * Resolves when everything that the page shows by now is on the screen. An animation frame alone is not enough: it runs
 * before the browser paints, and work that starts in it would hold back the very picture that announces the work.
 */
export const painted = (): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(done, hiddenAfter);
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 0)));
    function done() {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      resolve();
    }
  });
