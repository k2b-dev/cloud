import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type launchBrowser, pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { recordResizeObservers } from "../../../../../../packages/ui/test/resize-observers";
import { topicFiles } from "../topics/topic-files";
import { formGroups } from "./form-groups";
import type { AnyShowcase } from "./showcase";
import { partSlug } from "./slug";
import { variantSlug, variantValues } from "./values";

type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;

// Network idle can precede the island replacing the server DOM. Its props comment disappears on mount.
// Wait before reading boxes or pressing controls. A detached header still has text but every box is zero.
export const showcaseMounted = () =>
  [...document.querySelectorAll("solid-island")].every((island) => island.firstChild?.nodeType !== Node.COMMENT_NODE);

/**
 * The symbols that say their name in the browser's own hint: buttons and links without words that carry a title. They speak
 * through the shared tip (`data-k2-tip`). One that is off may keep its reason as the title until the reason's tip has loaded.
 */
const browserHints = () =>
  [...document.querySelectorAll<HTMLElement>(".ui-stage :is(button, a, summary, [role=button])[title]")]
    .filter((control) => control.title && !control.textContent?.trim() && control.getAttribute("aria-disabled") !== "true")
    .map((control) => `a symbol names itself in the browser's hint: ${control.title}`);

/** How long a page must ask for nothing. Longer than the 200 ms after which `preloadWhenIdle` starts a download in WebKit. */
const quietMs = 250;
const loadDeadlineMs = 10_000;

/**
 * Follows the requests of a page. `ended` waits until the example asks for nothing more, and answers with what it still
 * asks for when the deadline passes.
 *
 * An example may load its parts one after another, such as the PDF viewer its engine and then its worker. WebKit refuses a
 * worker that starts while the next page is on its way, and the next example would collect that error (#6576). No request is
 * open between two parts, so the page must stay quiet for a moment too. The page counts that time itself: while it is busy
 * with one part, its timer waits as well.
 */
const followRequests = (page: Page) => {
  const open = new Map<object, string>();
  let started = 0;
  let latest = "";
  page.on("request", (request) => {
    // The development server's reload stream stays open by design.
    if (request.resourceType() === "eventsource") return;
    started++;
    latest = request.url();
    open.set(request, latest);
  });
  page.on("requestfinished", (request) => open.delete(request));
  page.on("requestfailed", (request) => open.delete(request));
  return {
    ended: async (): Promise<string[]> => {
      const deadline = performance.now() + loadDeadlineMs;
      for (;;) {
        const before = started;
        await page.evaluate((ms) => new Promise((resolve) => setTimeout(resolve, ms)), quietMs);
        if (!open.size && started === before) return [];
        if (performance.now() < deadline) continue;
        const asked = open.size ? [...open.values()] : [latest];
        // The next example answers only for its own requests.
        open.clear();
        return [`still loads after ${loadDeadlineMs / 1000} s: ${asked.join(", ")}`];
      }
    },
  };
};

/**
 * Whether what the open controls of the page show is drawn. A control says `aria-expanded="true"` before that: on a phone,
 * the sheet of a long list stays hidden until the code that presents it has loaded, and only then starts to move (#6799).
 */
const expandedIsDrawn = () => {
  const controls = [...document.querySelectorAll('[aria-expanded="true"]')];
  return (
    controls.length > 0 &&
    controls.every((control) => document.getElementById(control.getAttribute("aria-controls") ?? "")?.getClientRects().length)
  );
};

export async function visitPreview(page: Page, address: string) {
  await page.goto(address, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(showcaseMounted);
}

// What people operate: the form index, and the parts of the topics about actions, dialogs and filters. The headings come
// from the Markdown itself, because `topics` needs the SSR plugin that a test file registers after this import.
const controlTopics = ["actions-and-menus", "dialogs-and-overlays", "filter-sort-group"];
const controls = new Set(
  [
    ...formGroups.flatMap(({ names }): readonly string[] => names),
    ...topicFiles
      .filter(([slug]) => controlTopics.includes(slug))
      .flatMap(([, source]) => [...source.matchAll(/^### (.+)$/gm)].map((heading) => heading[1]!)),
  ].map(partSlug),
);
const groupOf = (slug: string) => (slug.startsWith("chart-") ? "charts" : controls.has(slug) ? "controls" : "components");

// Each group runs in a test file of its own. All select from the same registry, so a new example always runs once.
export function testVariants(
  group: ReturnType<typeof groupOf>,
  showcases: Readonly<Record<string, AnyShowcase>>,
  scene: () => { browser: Browser; origin: string },
) {
  // Each variant gets a new document at both widths. Reuse the two windows to bound the number of browser contexts.
  describe("every variant renders wide and on a phone", () => {
    const widths = [1440, 390];
    let pages: Page[];
    let requests: ReturnType<typeof followRequests>[];
    beforeAll(async () => {
      pages = await Promise.all(
        widths.map(async (width) => {
          const page = await scene().browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
          // A size loop still fails the example; the record names the observers behind it.
          await recordResizeObservers(page);
          return page;
        }),
      );
      requests = pages.map(followRequests);
    });
    afterAll(async () => {
      await Promise.all(pages.map((page) => page.close()));
    });
    for (const [slug, item] of Object.entries(showcases)) {
      if (groupOf(slug) !== group) continue;
      test(slug, async () => {
        const problems = await Promise.all(
          pages.map(async (page, index) => {
            const errors = pageErrors(page);
            const problems: string[] = [];
            for (const name of Object.keys(item.variants)) {
              const found: string[] = [];
              let loaded: Promise<string[]> | undefined;
              try {
                await visitPreview(page, `${scene().origin}/en/ui/stage/${slug}?variant=${variantSlug(name)}`);
                const values = variantValues(item, name);
                // The stage opens its dialog or menu after mount. Measure once that transition has finished.
                if (item.opens === true) await page.locator(".k2-dialog, .k2-search-dialog").first().waitFor({ timeout: 10_000 });
                else if (item.opens && values.open) await page.waitForFunction(expandedIsDrawn, undefined, { timeout: 10_000 });
                // Counted beside the checks, so an example that has loaded waits little longer than its checks take.
                loaded = requests[index]!.ended().catch((error) => [String(error)]);
                await settled(page);
                const parts = await page.locator(".ui-stage").evaluate((element) => element.querySelectorAll("*").length);
                if (parts < 2) found.push("draws nothing");
                const beyond = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
                if (beyond) found.push(`scrolls sideways by ${beyond} px`);
                if (group !== "charts") found.push(...(await page.evaluate(browserHints)));
              } catch (error) {
                found.push(String(error));
              }
              found.push(...((await loaded) ?? []));
              for (const problem of [...found, ...errors.splice(0)]) problems.push(`${name} at ${widths[index]} px: ${problem}`);
            }
            return problems;
          }),
        );
        expect(problems.flat()).toEqual([]);
      }, 60_000);
    }
  });
}
