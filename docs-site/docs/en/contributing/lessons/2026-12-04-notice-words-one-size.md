### A warning's words read smaller than a note's

- **What happened:** In `@k2b/ui` v2 a `Notice` with `tone="warn"` or `tone="bad"` set its words one step smaller (12/16 px) than `note`, `neutral` and `ai` (13/20 px). Side by side, the more urgent notice read as the quieter one.
- **Root cause:** `.k2-notice-text` used the meta type, and one rule lifted only `note`, `neutral` and `ai` to the row's type; each new tone joined that list by hand, the warning tones never did. The sign's first-line offset (`--k2-notice-line`) had the same per-tone list.
- **Error class:** A shared part's size decided per variant through an opt-in list, so variants drift apart in a property that should not depend on them.
- **Guard:** `packages/ui/src/v2/notice-tones.browser.test.ts` measures the words of every tone, as a band, a titled band and a card, at 1440 and 390 px in Chromium and WebKit, against the row's type, and checks that an untitled band's sign stays beside its first line.
