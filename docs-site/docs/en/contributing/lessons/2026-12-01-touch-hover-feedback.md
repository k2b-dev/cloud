### A tap left a navigation entry looking selected

- **What happened:** Tapping the v2 phone menu's “Mehr” fold left its grey hover background visible after release.
- **Root cause:** The phone menu renders the shared `Navigation` through `V2WorkspaceNavigation`. Its hover fill applied on touch screens, where WebKit keeps `:hover` after a tap. Other v2 hover rules had the same exposure.
- **Error class:** Pointer hover feedback applied without checking the device's hover capability.
- **Guard:** `mobile-navigation.browser.test.ts` checks the real v2 phone fold after a touch tap and preserves mouse hover. The v2 menu and touch-hover browser tests cover menu entries and other surfaces; `v2-css.test.ts` requires the hover/fine-pointer media condition around every v2 hover rule. Keyboard focus, pressed feedback and persistent states remain independent of hover.
