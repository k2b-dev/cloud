### A dialog's growing status moved or hid the field a person typed in

- **What happened:** In `@k2b/ui` v2 a `Dialog` sits in the middle of the window. A person typed an amount, and the dialog's `status` (what is left of a payment) grew from one line to several. The dialog was centred again, and the amount field jumped up under the cursor. A first fix kept the dialog's box and took the whole growth from the content, but on a 390 px sheet that left only a strip of the amount field. Later rounds found two more gaps. A shorter window kept the old position, so the foot went under the window's edge. A field further down was cut off with no scroll to show it.
- **Root cause:** The dialog is centred with `inset: 0; margin: auto`, so any change of its height moves its top. Taking the growth from the content had no lower bound: nothing knew which part of the content the person was using. The kept layout also did not end when the window changed size.
- **Error class:** A layout reacts to a change in one part by moving or shrinking the part the person is working in. It has no floor that names what must stay usable, and nothing frees it when the space around it changes. The rule that answers it: the active field stands still and stays whole.
  - A centred dialog keeps its top and grows down to its largest height. After that its content gives room down to the field. Then the dialog moves up, and only after that does the content scroll as little as shows the field.
  - A sheet is the exception to growing. It stands on the window's bottom, so growing would move its top and the field under the finger. Its box stays, and its content gives the room and scrolls.
  - A window that changes size lays the dialog out anew inside it and shows the focused field whole, at every step.
- **Guard:** `packages/ui/src/v2/dialog-status.browser.test.ts` sets a long status and types while it is long. It covers:
  - the amount at the content's start, at 1440 × 800, 390 × 800 (sheet) and 1440 × 360;
  - a field further down, in a window with just enough air for the growth (the dialog moves up), 1440 × 360 (the content scrolls just to the field's end) and 390 × 800 (the sheet keeps its box);
  - a window that shrinks from 800 to 360 px while the status is long, and one that shrinks in four steps with the field further down (the field must be whole at every step, not only the first).

  It asserts what must stay still, that the field is whole in sight and takes the keys, and that the foot stays in the window.
