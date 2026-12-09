### Spaces reopened the last Space, but not in the view it was left in

- **What happened:** A person left a Space in the board or in the week of its calendar. The next time Spaces opened that Space, it showed the list, or the calendar's month.
- **Root cause:** The page recorded only which Space was open last. The Space's stored view changed only through the settings dialog, and the calendar always fell back to the month when the address named no view.
- **Error class:** A preference that only a settings form writes, while the person sets it every day through normal navigation.
- **Guard:** The page records the view it shows once, the first time it is seen, and the calendar records its day, week, month or year once those days have loaded. The server opens a Space in the remembered view when the address names none, and drops stored values it does not know. `remember-space.behavior.test.tsx`, `workspace-state.test.ts` and the month suite's "a view that cannot load" test check this; each fails without the change.
