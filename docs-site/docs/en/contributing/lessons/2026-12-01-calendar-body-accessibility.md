### Calendar styling and names must preserve the visible content

- **What happened:** Calendar bodies failed axe in WebKit: event and date names omitted visible text, the Spaces port reduced text contrast below 4.5:1, and phone agenda groups skipped a heading level. Event-detail avatars also lacked an accessible name.
- **Root cause:** Explicit accessible names replaced abbreviated dates and rendered event content with differently formatted text. The port mixed category colors into text, used pale neutral tokens and reduced time opacity. Agenda groups used a fixed `h3` below the page's `h1`. An empty avatar alternative left the initials fallback unnamed.
- **Error class:** Presentation overrides break accessible names, text contrast and document structure.
- **Guard:** `calendar-a11y.browser.test.ts` scans month, week and day views at 1440 and 390 pixels in both themes, including overflow lists and event details. The Spaces calendar accessibility group scans the real application fixture at both widths. These suites run in Chromium and WebKit; the content render contract also checks inherited and explicit heading levels.
