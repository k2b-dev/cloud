### The chat menu scrolled sideways during a response

- **What happened:** A running chat lost the end of the archive hint. The menu could still offer to mark the chat done.
- **Root cause:** A full sentence occupied a single-line metadata slot. Only the archive action checked the live turn when the sidebar still showed the previous state.
- **Error class:** A disabled action lost its explanation and a related action missed a live state transition.
- **Guard:** `AssistantV2.chat.browser.test.ts` measures the open menu while the active turn runs and checks that both actions are disabled.
