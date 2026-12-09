### A tall popover ran past the bottom of the window

- **What happened:** On a desktop, the "Members" popover of a group in the v2 permission editor ran about 290 px past the window's bottom once the group had 20 members, also on main. Its end, the button that loaded more members, could not be reached with the mouse.
- **Root cause:** `.k2-pop` limited its height only to the window (`100dvh - 16px`), not to the room below its button. The placement gives that room as `--available-height`, which the selection list already used, but the popover did not.
- **Error class:** A floating panel that limits its height to the viewport instead of the room on the side it opens on.
- **Guard:** The popover is at most `min(100dvh - 16px, var(--available-height))` high and scrolls inside. The permission editor's browser test opens a group of 95 members at 1440 and 390 px, checks that the popover ends inside the window, and scrolls the windowed member list to its end, through a failed page and its retry.
