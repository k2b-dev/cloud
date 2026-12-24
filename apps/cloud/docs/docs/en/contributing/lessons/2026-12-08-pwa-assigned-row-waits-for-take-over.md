### The PWA showed "Nobody" while it still asked whether to take the task over

- **What happened:** In the Spaces PWA, unticking the person who works on a task asks whether to take it over. While that question was open, the task's "Assigned" row already showed "Nobody", as if the removal were saved (#6032).
- **Root cause:** `togglePerson` in `packages/spaces/src/pwa/TaskFields.tsx` showed every choice at once and only then queued the save, which asked the question. A removal that needs the question now shows after "Take over"; Cancel leaves the row as it was.
- **Error class:** A change that a question can still cancel shows as done before the question is answered.
- **Guard:** `packages/spaces/src/pwa/TaskDetail.behavior.test.tsx` checks that the row and the sheet still name the person while the question is open, that "Take over" shows the new list while it saves, and that Cancel saves nothing and keeps the person. The first check failed before the fix.
