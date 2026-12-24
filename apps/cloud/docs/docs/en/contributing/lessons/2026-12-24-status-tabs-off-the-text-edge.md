### Tabs in a pane's status stood on the pane's own edge

- **What happened:** Tabs passed directly as the `status` of a pane started at the edge of the pane. The title of the section below them started 20 px further in, or 16 px on the phone.
- **Root cause:** The rule that sets tabs on the text edge named only the `head` slot. The `status` slot had no rule of its own.
- **Error class:** An edge rule is written for one slot, and the same component loses its edge in the next slot.
- **Guard:** `packages/ui/src/v2/status-tabs.browser.test.ts` places tabs in the `status` alone, under a head and in a `Bar`, at 1440 and 390 px. In each case their first word must start where the title of the section starts.
