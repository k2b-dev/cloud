### A shared browser needs one terminal failure for later opens

- **What happened:** A WebKit file in the gate for #5217 spent seven further 60-second test deadlines after its first failed click. A WatchDogQueue SIGTRAP was recorded later, so the log does not establish that the crash began the stall.
- **Root cause:** The shared helper bounded launch and browser close, but not page/context opening. A replacement's own launch timeout or endpoint failure was forgotten, allowing each later test to start another attempt. The cause of the native WebKit stall remains unestablished.
- **Error class:** A shared test resource becomes unavailable, but each consumer repeats an unbounded operation instead of receiving the resource's failure.
- **Guard:** `packages/ui/test/browser.browser.test.ts` pins the named opening deadline, crash-event handling, one endpoint failure and the same error on later opens. Its recovery children prove that ordinary Bun test timeouts can recover, including a timeout that kills a replacement during launch. No existing test deadline is increased.
