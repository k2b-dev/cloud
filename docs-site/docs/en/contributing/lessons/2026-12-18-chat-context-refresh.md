### A chat refresh made old files look new

- **What happened:** A recent recording repeatedly drew attention while the chat was working.
- **Root cause:** A refresh replaced row objects and stopped the timer that should have cleared the recent state.
- **Error class:** A temporary UI state followed a refresh cycle instead of the identity of the item.
- **Guard:** `AssistantChatContextBox.behavior.test.tsx` advances a frozen clock across refreshes and a held reading position. Only a new file path earns a fresh mark.
