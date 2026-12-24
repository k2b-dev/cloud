### Idle time counted toward the next chat response

- **What happened:** A newly started response showed 54 minutes of work after five seconds.
- **Root cause:** The timeline stopped its timer between turns. A reactive calculation read its last tick before the timer restarted and saved that tick as the next start time.
- **Error class:** A cached clock crosses an activity boundary.
- **Guard:** The idle timeline test in `packages/cloud/src/ai/chat/timeline.behavior.test.tsx` starts two turns after long pauses and reconciles the second with the server's timing and waiting duration.
