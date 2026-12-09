### A silent identity topic left event-only live channels without a bound

- **What happened:** Event-only live channels learn about ended sessions, group changes and account changes only
  through Core's identity events. When Core's outbox delivery or a follower of its topic stopped without an error,
  those channels heard nothing, and only the local expiry timers still applied. An application without app access
  rules also had no periodic check.
- **Root cause:** The follower in `packages/cloud/src/events/app-access.ts` reacted to errors, but a stream that
  went quiet looked the same as a stream without changes.
- **Error class:** A consumer that relies on events for a bound treats silence as "nothing happened" instead of as
  missing evidence.
- **Guard:** Core writes a heartbeat to its live topic every 20 seconds through the outbox. A follower that hears
  nothing for 50 seconds, the app access guard's recheck interval, fails like on an error: every listener checks again
  and the follower reconnects. `packages/cloud/src/events/identity-heartbeat.integration.test.ts` pins the derivation
  of both numbers, the heartbeat's statement count and that the outbox holds at most one, and shows that a silent
  topic makes listeners check again while heartbeats keep it quiet.
  `packages/cloud/src/ai/live-channel.integration.test.ts` shows that an ended session closes during silence and a
  valid one stays. Both tests fail without the silence check.
