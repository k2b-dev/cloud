import type { Page } from "playwright";

/**
 * Presses twice with a pause of exactly `pause` ms for the page. Its clock stands still but for that pause, so a busy
 * machine cannot turn a double click into two presses. After it the page's own clock goes on.
 */
export const pressTwice = async (page: Page, press: () => Promise<void>, pause: number): Promise<void> => {
  const stand = (by: number) =>
    page.evaluate((more) => {
      const at = performance.now() + more;
      performance.now = () => at;
    }, by);
  await stand(0);
  await press();
  await page.waitForTimeout(pause);
  await stand(pause);
  await press();
  await page.evaluate(() => Reflect.deleteProperty(performance, "now"));
  // longer than a second press can belong to the first one
  await page.waitForTimeout(560);
};
