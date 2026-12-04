### A hosted v2 workspace lost its navigation with a smaller browser font

- **What happened:** With a 12 px browser font, between 576 and 768 px, a Grids v2 table in the Cloud shell showed neither the shell's phone bar nor the workspace's sidebar or its menu button. The tables, the Grids search, "Neu" and the base switch were out of reach.
- **Root cause:** `@k2b/ui` gives up the workspace's own menu button and folds the head's search when the host marks the scope (`data-k2-host-navigation`, `data-k2-host-search`, `data-k2-host-menu`). It did so under `768px`, while the Cloud shell shows its phone bar under `48rem`. With the default 16 px font both are 768 px; with a smaller font 48rem is narrower, and between the two neither the host nor the workspace offered the navigation.
- **Error class:** Two layers that hand a control to each other at a breakpoint, written in different units.
- **Guard:** `phone-nav.browser.test.ts` sets a 12 px browser font in Chromium and checks every host mark at 560, 575, 576, 700 and 767 px: the workspace's menu button shows exactly where no host bar shows (from 576 px), and it opens the sidebar. Without the change it fails at 576, 700 and 767 px.
