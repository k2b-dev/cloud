### The first visit could load a correct page twice

- **What happened:** The browser reloaded a freshly mounted page when its time zone matched the server's.
- **Root cause:** The shell checked only whether its cookie was missing and never compared the time zone used for rendering.
- **Error class:** A missing preference triggers work even when its effective value stays the same.
- **Guard:** Browser tests count initial documents and exercise the first click both with matching time zones and after a time zone correction.
