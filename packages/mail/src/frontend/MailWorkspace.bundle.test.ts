import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { cloudLanguageBuild, islandBundleSize } from "../../../../scripts/fixtures/island-bundle-size";

// Measured with this helper (#3729): 404,565 B on 309c61ccd6 before the split, 343,569 B after it (Bun 1.4.2). With the
// form prompt's fields on demand (#3771): 343,901 B on dda9e40432 before, 325,300 B after. Since #3770 a page loads
// its language's build: on top of #3771, 302,286 B for English and 306,791 B for German. The budget is the larger
// value plus about 2 %, rounded up to the next KiB: 306 KiB. It may only go down. One exception, measured 04.12.2026 on
// main ce156386d4: 313,211 B (de) and 309,111 B (en), 133 B under the budget; with a disabled `Button` that says why
// (#5565: its focusable `aria-disabled`, description, hint and form stand-in, which the server's first render and
// hydration need in the eager graph; its tip loads apart) 313,401 B and 309,253 B. The budget is the next KiB above the
// larger value, without the 2 %: 307 KiB. On 04.12.2026 the page swap that keeps its search field (#5635) added 600 B
// to the larger value, measured on main 9df43779bb: 313,023 B (de) and 308,825 B (en) before, 313,623 B and 309,728 B
// with it (Bun 1.4.4). The budget grew by those 600 B, so the margin above the larger value stays.
export const MAIL_WORKSPACE_EAGER_BROTLI_BUDGET = 307 * 1024 + 600;

const entry = resolve(import.meta.dir, "MailWorkspace.island.tsx");

test("the Mail workspace island keeps its composer, viewer and dialogs outside its eager budget", async () => {
  for (const [language, shipped, other] of [
    ["en", "Move to folder", "In Ordner verschieben"],
    ["de", "In Ordner verschieben", "Move to folder"],
  ] as const) {
    const size = await islandBundleSize([entry], undefined, cloudLanguageBuild(language));
    console.info(`Mail workspace eager (${language}): ${size.eagerBrotliBytes}/${MAIL_WORKSPACE_EAGER_BROTLI_BUDGET} B Brotli`);
    expect(size.eagerBrotliBytes).toBeLessThanOrEqual(MAIL_WORKSPACE_EAGER_BROTLI_BUDGET);
    // Each language's build ships its own messages and not the other language's.
    expect(size.eagerText).toContain(shipped);
    expect(size.eagerText).not.toContain(other);
    // The sidebar's Code status needs only its own label, never the Code page's full catalog.
    expect(size.eagerInputs.filter((input) => /\/code-page\/messages\.ts$/.test(input))).toEqual([]);
    for (const onDemand of [
      /\/MailComposer\.tsx$/,
      /\/MailComposerEditor\.tsx$/,
      /\/MailTextEditor\.tsx$/,
      /\/mail-composer-messages\.ts$/,
      /\/MailScheduleDialog\.tsx$/,
      /\/MailActivityDialog\.tsx$/,
      /\/MailBulkTagDialog\.tsx$/,
      /\/mail-remaining-messages\.ts$/,
      /\/content\/Lightbox\.js$/,
      /\/content\/FileView\.js$/,
      /\/layout\/Panes\.js$/,
    ]) {
      expect(size.dynamicInputs.some((input) => onDemand.test(input))).toBe(true);
      expect(size.eagerInputs.filter((input) => onDemand.test(input))).toEqual([]);
    }
  }
}, 180_000);
