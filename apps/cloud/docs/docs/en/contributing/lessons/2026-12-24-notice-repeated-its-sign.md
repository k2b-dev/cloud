### A notice showed its sign a second time on its button

- **What happened:** A notice with the refresh symbol as its sign showed the same symbol again on its button "Reload".
- **Root cause:** A `Notice` draws its sign and its actions separately. The application gave both the same symbol, because both say the same thing.
- **Error class:** Two parts of one component each take a symbol from the application, and neither knows the symbol of the other.
- **Guard:** `Notice` leaves out the symbol of an action when it is the notice's own sign, whether given or taken from the tone. `packages/ui/src/v2/notice-sign.render.test.tsx` checks `actions`, `primary` and `deeds`, and that every other symbol stays.
