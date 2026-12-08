### A shell singleton cannot safely host a second provider frame

- **What happened:** Reusing the shell's panel controller for an Assistant resource tab would bind that tab to the shell's container and selected provider.
- **Root cause:** Frame creation, readiness and the provider message protocol were owned by the singleton shell slot rather than by each embedding owner.
- **Error class:** A shared frame protocol coupled to one global consumer.
- **Guard:** `panel-frame-host.behavior.test.ts` mounts two independent owners and checks message isolation, synchronous leave vetoes and disposal. The existing panel-slot behavior and browser assertions remain unchanged.
