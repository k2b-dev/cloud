### The photo viewer still faded in with reduced motion

- **What happened:** A photo in the iPad preview took 150 milliseconds to fade in even when the browser requested reduced motion. The picture and backdrop already respected the preference.
- **Root cause:** The opening rule matched `.k2-lightbox[open]`. The later reduced motion rule matched only `.k2-lightbox`, so the opening transition won on specificity.
- **Error class:** A state selector overrides an accessibility preference.
- **Guard:** `lightbox.browser.test.ts` opens a touch gallery with reduced motion enabled and checks the computed transition durations on both the open dialog and its picture using the shipped stylesheet.
