### Keep calendar popover state in sync when opening it

- **What happened:** Space opened the month day popover after a click, but its list stayed empty in the behavior suite.
- **Root cause:** Rendering depended only on the native `beforetoggle` event. The DOM harness implements the popover methods without emitting that event.
- **Error class:** Imperative surface state and reactive content state diverged.
- **Guard:** Synchronize the open signal after calling the popover methods as well as on native toggles. Keep the existing behavior test for Space, refreshed entries and late quick-create closes. A browser regression test also checks that refreshing the grid preserves the open day's pending request and loaded entries.
