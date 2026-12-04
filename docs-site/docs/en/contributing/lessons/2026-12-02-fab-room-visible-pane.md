### The room for the floating button went to a pane the phone hides

- **What happened:** in every v2 Mail list on the phone the "Neu" button covered the last row or "Weitere laden". The room under the list's end was there, but in the empty reader's place.
- **Root cause:** the rule gave the room to the last pane of a split. While no mail is open that is the empty place of the detail, which the phone does not show.
- **Error class:** a rule about the last part of a row counts a part that is hidden at that width.
- **Guard:** the room goes to the last pane that is shown. `fab-room.browser.test.ts` has a list beside the empty place of its reader and checks that its last row stands above the button.
