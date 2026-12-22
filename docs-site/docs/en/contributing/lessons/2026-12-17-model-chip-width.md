### A short model name left a gap before the microphone

- **What happened:** Picking a short model class left empty space after the arrow. Hovering highlighted the whole gap.
- **Root cause:** The model button reserved 148 pixels for every label. Its browser test required the left edge to stay put even though the microphone and Send sit on the right.
- **Error class:** A fixed control width preserves the wrong edge when a label changes.
- **Guard:** `packages/assistant/src/frontend/model-chooser.browser.test.ts` checks that the button fits the selected class, the hover surface covers the button, and the arrow and adjacent controls stay in place with and without dictation.
