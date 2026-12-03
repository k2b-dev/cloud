### Choosing a thread on the v2 chat page did nothing

- **What happened:** On the v2 chat page, choosing another thread in the head's picker, or a discussion in a place's menu, closed the menu and left the chat where it was.
- **Root cause:** Both menus are choice sections of the v2 `Menu`. A choice's entries are radio options: the menu reports the chosen value to the section's `onChoose` and ignores an entry's `href` and `onNavigate`. The sections carried only links and no `onChoose`, so the choice went nowhere.
- **Error class:** An entry of a choice section carries a link or an `onNavigate` that the menu never follows.
- **Guard:** `v2/ChatV2.browser.test.ts` chooses a thread from the keyboard and with a pointer and waits for its address, and chooses a place's discussion and waits for the focus on its way back, as the menu goes with the stream it stood in. A type that keeps `href` and `onNavigate` out of choice entries in `@k2b/ui` would catch the class at compile time; it is proposed to the UI lane.
