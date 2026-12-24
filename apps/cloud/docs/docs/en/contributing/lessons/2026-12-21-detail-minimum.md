### A docked detail covered the end of the main column

- **What happened:** At 1024 px a detail with a 520 px minimum covered 32 px of the main column. After a viewport change WebKit could also show the panel in a track with no width.
- **Root cause:** The grid tested the width token alone while the panel honoured its larger minimum. WebKit could keep the previous host query at the desktop boundary.
- **Error class:** A layout switches modes using a different size constraint from the component it positions.
- **Guard:** `detail-float.browser.test.ts` checks both sides of the threshold, the full divider and its pointer targets. `workspace-host-frames.browser.test.ts` compares the server, first mounted and settled frames on repeated reloads.
