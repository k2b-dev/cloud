### The text preview lost the details of an activity

- **What happened:** The screen outline printed empty brackets after a change and left out the actor, time, and place.
- **Root cause:** The outline looked for the activity flag on the entry. The flag belongs to the row inside the entry, so the outline read every change as a dated record.
- **Error class:** The text preview still reads the old structure of a component.
- **Guard:** `describe.test.ts` renders a history and a single virtual event. It checks the action, actor, time, place, and description, including an automatic event.
