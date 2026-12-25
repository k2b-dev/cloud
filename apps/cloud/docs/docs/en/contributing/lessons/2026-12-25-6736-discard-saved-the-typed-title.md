### Discard saved the text it should have thrown away

- **What happened:** Someone who had the cursor in the title of an item in Spaces and pressed "Discard" at its notice saved their own text over the title that another person had written. With Tab the buttons could not be reached at all, because the notice was gone before the focus arrived.
- **Root cause:** The title saves when it loses the focus, and it did not ask where the focus went. Pressing "Discard" took the focus out of the title, so the save started before the click arrived. "Discard" then did nothing, because a save was running.
- **Error class:** A field that saves on leaving also saves when the person goes to a button that belongs to the same change.
- **Guard:** `space-screen-title.browser.test.ts` presses "Discard" and "Retry" from inside the title and the description, with the mouse, the keyboard, and touch, and checks every request and the stored title. It also checks that going on from the notice to anything else still saves, and so does the browser's way back, where the field goes away without having lost the focus first. Tests of a field that saves on leaving start its buttons from inside the field.
