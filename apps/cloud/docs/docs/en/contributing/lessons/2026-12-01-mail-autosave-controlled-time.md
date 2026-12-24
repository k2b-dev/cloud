### Step autosave time and choose when each server answer arrives

- **What happened:** Mail's continuous typing and committed-save recovery browser cases failed under VM load (#5029).
- **Root cause:** The typing case spent a real minute pacing keystrokes while every PUT waited another 850 ms. The replay case relied on that same delay to keep its retry in flight during later edits. CPU contention stretched the exercise and decided which input a save captured.
- **Error class:** A timing-sensitive autosave test relies on wall-clock pacing and incidental network latency to produce its intended ordering.
- **Guard:** `controlAutosave()` pauses the browser clock, and explicit response gates hold each PUT across later edits. The typing case advances 60 one-second steps with real keystrokes and retains every final content, recipient, concurrency and conflict assertion. The recovery case explicitly observes all three PUTs before releasing their answers, retaining the exact revision/body sequence. `closeControlled()` releases held answers and drains active handlers before the next case. Production code and test deadlines stay unchanged.
