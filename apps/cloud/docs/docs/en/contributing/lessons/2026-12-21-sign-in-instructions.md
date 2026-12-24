### The sign-in form moved when the browser asked for a passkey

- **What happened:** Switching to a passkey moved the account selector and the fields down by one line. The controls moved back when the prompt closed.
- **Root cause:** The instructions for the different credentials shared a narrow column. The longer translations wrapped onto a second line.
- **Error class:** A changing status message shifts the controls beneath it.
- **Guard:** `pages/auth/page.browser.test.ts` measures the rendered instructions and the next control in English and German at 320, 390, and 1440 pixels. It checks both the initial instruction and the waiting state with the shipped fonts.
