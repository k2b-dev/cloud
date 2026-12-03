### A rail whose module failed to load lost its saved state and its focus handover in silence

- **What happened:** The `rail-base` chunk of a server-rendered v2 workspace failed to load. The sidebar still narrowed and opened. A focus the rail held went nowhere when the window narrowed to a phone, the next page came without the change, and nothing on the page said so (#5214).
- **Root cause:** Keeping the state lived in the optional module, and the workspace started its import once as it attached and swallowed the failure.
- **Error class:** An optional module carries an essential duty, and its failed load ends in silence.
- **Guard:** The state is kept by `rail-keep.ts`, which the frame entry always has. A deed that needs the missing module shows the page's notice with "Retry", and each later use loads it again. `attach.browser.test.ts` blocks the chunk and narrows the sidebar: the change is in the cookie at once and reaches the next page, the notice shows, and "Retry" brings the module, which hands the focus on. Both tests fail on the old code.
