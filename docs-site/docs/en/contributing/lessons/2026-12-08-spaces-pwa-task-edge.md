### An opened task in Spaces in the Cloud app ended 8 px from the edge

- **What happened:** On a phone, an opened task's content ended 8 px from the right edge, while the list ended 16 px from it. The checklist count and the comment's Send button almost touched the edge (#6061).
- **Root cause:** A workspace level body pads its content with only 0.5 rem. The list adds its own 0.5 rem in `.spaces-pwa-pane__scroll`; `.spaces-pwa-task` added none.
- **Error class:** Two levels of one surface that each own part of their inset, where one forgets its part, so their edges differ.
- **Guard:** `.spaces-pwa-task` pads its column by 0.5 rem on both sides and widens its limit to 45 rem, so the text column stays 44 rem wide on a wide screen. `pwa-layout.browser.test.ts` checks that at 390 px the task's content ends where the list's does, 16 px from the edge, and that at 1440 px the task keeps a 44 rem column under its head. The 390 px test fails with the old CSS.
