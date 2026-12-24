### A failure's longer words move the button under the pointer

- **What happened:** A save in a settings form failed. `UnsavedBar` replaced its count with "Not saved: <reason>", the
  centred bar grew, and Discard moved under the pointer that had pressed Save. A retry set the count back while it ran
  and the reason again when it failed, so the buttons moved on every retry. The natural second click discarded the
  change, with one change without a question.
- **Root cause:** The words and the buttons shared one centred row whose width followed the words. Each state of the
  bar (count, saving, failed) had its own width, so each change of state moved both buttons.
- **Error class:** Layout shift. A control's place depended on text that changes in reply to a press of that control.
- **Guard:** The reason takes the count's room in `v2.css`, out of the flow and cut with "…". Its whole words stay in
  the alert and the hint. The reason also stays while a retry runs. `packages/ui/src/v2/unsaved-bar.browser.test.ts`
  checks at 1440 and 390 px, in Chromium and WebKit, that the save button still covers its box after a failure and
  Discard does not reach it. It also checks that no frame of a failing retry moves either button.
