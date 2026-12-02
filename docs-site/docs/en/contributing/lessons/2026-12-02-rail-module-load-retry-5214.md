### A rail whose module failed to load lost focus handover and its saved state until a reload

- **What happened:** The `rail-base` chunk of a server-rendered v2 workspace failed to load. The sidebar still narrowed and opened. A focus the rail held went nowhere when the window narrowed to a phone, and the next page came without the change (#5214). Read from the code, reproduced by the new test.
- **Root cause:** The workspace started the import once as it attached and swallowed the failure, so nothing asked for the module again. A change made meanwhile was kept nowhere.
- **Error class:** An optional module is loaded once, and a failed load leaves a later use without it and in silence.
- **Guard:** `attach.browser.test.ts`, "a rail whose module failed to load gets it with its next use", blocks the chunk, narrows the sidebar, unblocks it and focuses an entry: the change is in the cookie and the focus is handed on. It fails on the old code. The module is now asked for by each use of the sidebar until it is there. A change made before is saved once it arrives.
