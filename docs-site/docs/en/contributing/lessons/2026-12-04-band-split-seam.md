### A band that ended a pane drew a second line beside the phone's seam

- **What happened:** On the phone, a `Pane.Split` whose first pane ended in a `Band` drew the band's bottom line directly on top of the seam, a doubled line between the panes (#5519).
- **Root cause:** The phone's rule that lets the last line inside a pane give way to the seam listed `.k2-sec` and `.k2-row`, but not `.k2-band`, the third part that draws its own bottom line.
- **Error class:** A shared rule that names its parts and misses one.
- **Guard:** The rule now names `.k2-band` too. `band-seam.browser.test.ts` checks at 390 px in Chromium and WebKit that the last band of such a pane draws no line, the band before it keeps its own, and the seam is the one line under it. The test failed before the change.
