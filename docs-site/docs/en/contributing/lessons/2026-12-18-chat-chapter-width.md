### Chapter markers disappeared beside the chat context

- **What happened:** A long chat could lose all its jump targets even on a desktop.
- **Root cause:** A second container name competed with the timeline's own name. The visibility rule also required a wide reading area after the side panel took its share.
- **Error class:** Conflicting container names and a layout threshold hid a navigation control.
- **Guard:** `AssistantV2.chat.browser.test.ts` checks the markers with the context available at four widths. It measures the gap to the text and follows a jump with the keyboard or touch.
