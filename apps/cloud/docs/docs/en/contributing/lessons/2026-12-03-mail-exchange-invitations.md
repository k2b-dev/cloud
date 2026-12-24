### Exchange invitation time zones fail before preview or import

- **What happened:** Mail could not preview or import Exchange and Teams invitations. Calendar responses also asked for a destination even after the invitation had been imported.
- **Root cause:** Spaces sent Windows TZIDs directly to Intl and ignored embedded VTIMEZONE definitions. German error localization hid the parser's cause. Mail's response command omitted the destination flag and its service ignored the existing invitation link when no mailbox default was set.
- **Error class:** A standards boundary assumes one producer's identifiers, and a generic error hides the unsupported input.
- **Guard:** Spaces calendar invitation and time zone unit tests cover a sanitized Exchange fixture, common Windows zones in winter and summer, isolated custom VTIMEZONE rules, yearly observances, consistent definition errors, and bounded expansion. Mail's calendar invitation integration test exercises preview, repeated import, response draft creation, and specific failures through real Spaces capability handlers. The CLI test checks that `calendar respond --space` forwards its destination and retry key.
