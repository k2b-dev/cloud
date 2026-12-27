import type { Page } from "playwright";

type HeldFrames = { releaseFrames: () => void };

/**
 * Runs `drag` while the page's animation frames wait, so every pointer event of it arrives before the first frame, as on
 * a busy machine. `drag` ends at the edge with the pointer still down. Returns how far `scroller` moved in the ten
 * frames after it: more than 0 is down, less than 0 is up.
 */
export const scrolledAfterOneFrameDrag = async (page: Page, scroller: string, drag: () => Promise<void>): Promise<number> => {
  const before = await page.evaluate((selector) => {
    const nativeFrame = window.requestAnimationFrame;
    const held: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (callback) => held.push(callback);
    (window as unknown as HeldFrames).releaseFrames = () => {
      window.requestAnimationFrame = nativeFrame;
      for (const callback of held) requestAnimationFrame(callback);
    };
    return document.querySelector(selector)!.scrollTop;
  }, scroller);
  await drag();
  return page.evaluate(
    async ({ selector, before }) => {
      (window as unknown as HeldFrames).releaseFrames();
      for (let frame = 0; frame < 10; frame++) await new Promise((done) => requestAnimationFrame(done));
      return document.querySelector(selector)!.scrollTop - before;
    },
    { selector: scroller, before },
  );
};
