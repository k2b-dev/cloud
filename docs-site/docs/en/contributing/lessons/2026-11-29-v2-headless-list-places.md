### A list without a workspace head lost what the head had placed

- **What happened:** Removing location-only heads (the head rule) left gaps: at 1024 px a 57 px row held only the drawer's button, the main action in a status row stood beside the phone's floating button, a search in a status row cut the lead to "2 von 3 M…", and a pane head of only actions sat 45 px high beside a detail's 56 px head.
- **Root cause:** Each of these places was solved for the workspace head only: the drawer's button had no other line to stand in, `floats` was hidden only inside a head, the folded search existed only in a head, and the joined head row and the K1 rule knew only a status row as a list's first line.
- **Error class:** A rule written for one container (the workspace head) that the same parts need wherever an app moves them.
- **Guard:** `packages/ui/src/v2/headless-admin.browser.test.ts` draws an admin list without a workspace head at 1440, 1024 and 390 px (Chromium and WebKit) and checks the drawer's button in the first line, the floating twin, the folded search with the whole lead, and K1 beside an open detail.
