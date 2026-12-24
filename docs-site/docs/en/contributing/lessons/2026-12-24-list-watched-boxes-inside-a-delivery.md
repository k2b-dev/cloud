### A list started to watch the page inside a resize delivery

- **What happened:** WebKit reported "ResizeObserver loop completed with undelivered notifications" on pages with a table preview, only now and then and only in CI. It failed pull requests that had not touched the list, and the page itself looked right.
- **Root cause:** WebKit can hand over the rows a list waits for in the microtasks after another resize observer's callback. The virtual list mounted there and at once observed its scroller and every ancestor up to the page. That delivery only goes deeper, so the boxes above the delivered one stayed undelivered.
- **Error class:** A component that observes boxes while it mounts does not know whether it mounts inside a delivery.
- **Guard:** The virtual list still places itself at once, but it and its engine watch their boxes from the next frame. A browser test lets the rows arrive inside another observer's delivery, for a list and a table, and fails on any reported loop.
