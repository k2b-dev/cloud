### A form's late focus took over from the person

- **What happened:** The WebKit test for task templates failed in the merge queue. It pressed an arrow key in the template choice, and the title received it. 6 of 150 repeats showed the same.
- **Root cause:** The task form puts the caret into the title two frames after it opens, because the dialog places a focus of its own first. It did not check whether someone had gone to another field by then.
- **Error class:** Deferred focus that ignores what happened in the meantime.
- **Guard:** `create-menu.browser.test.ts` draws the frames one by one, moves to another field between them and expects the focus to stay there. The form now remembers where the dialog put the focus and moves on only from there.
