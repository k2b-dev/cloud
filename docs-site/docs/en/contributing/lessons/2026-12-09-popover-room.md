### A tall popover ran past the bottom of the window

- **What happened:** On a desktop, the "Members" popover of a group in the v2 permission editor ran about 290 px past the window's bottom once the group had 20 members, also on main. Its end, the button that loaded more members, could not be reached with the mouse.
- **Root cause:** `.k2-pop` limited its height only to the window (`100dvh - 16px`), not to the room below its button. The placement gives that room as `--available-height`, which the selection list already used, but the popover did not.
- **Error class:** A floating panel that limits its height to the viewport instead of the room on the side it opens on.
- **Guard:** The popover is at most `min(100dvh - 16px, var(--available-height))` high and scrolls inside. A `@k2b/ui` browser test opens a popover in a window 220 px high and checks that it ends inside the window and scrolls, and that in a high window it shows its content whole.
