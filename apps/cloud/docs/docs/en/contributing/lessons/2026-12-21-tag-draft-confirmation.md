### A failed save erased the typed tag

- **What happened:** The field stayed open after a failed save, but the person had to type the tag again.
- **Root cause:** The check cleared the input as soon as it called `onChange`. The parent had yet to accept the change.
- **Error class:** A controlled input discards a draft before the caller confirms the new value.
- **Guard:** `form-controls.browser.test.ts` rejects a save, retries with the same text and checks that the new chip replaces the draft before the field can close.
