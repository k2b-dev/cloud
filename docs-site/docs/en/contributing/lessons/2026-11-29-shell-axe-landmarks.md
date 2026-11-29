### Every v2 port found the same axe violations, from the shell

- **What happened:** The Spaces ports ran axe on their pages and found the same violations on each, none of them the app's: the profile button's visible initials ("MM") were not part of its name, the rail and the page's sidebar were two unnamed complementary landmarks, and an incomplete profile or an expiring account put notices outside every landmark.
- **Root cause:** The shell's markup was never checked with axe as a whole page; the avatar wrote its initials as text inside a button named by `aria-label`, the rail's `aside` had no name, and the notices stood between the header and `main` without a landmark.
- **Error class:** Shared chrome that no single app owns stays unchecked, so each app's accessibility check reports it again as its own.
- **Guard:** `packages/cloud/src/ssr/shell-axe.browser.test.ts` runs axe (WCAG 2.1 A and AA and the landmark rules) on the real `Layout` around a v2 page at 1440 and 390 px, for a complete profile and the worst case, in German and English.
