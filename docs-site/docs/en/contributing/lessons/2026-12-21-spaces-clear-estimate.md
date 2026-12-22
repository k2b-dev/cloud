### A task could lose its estimate on save

- **What happened:** Saving an existing estimate without typing could clear it. Clearing the number could bring the old value back into the field.
- **Root cause:** The field displayed the saved number whenever the draft was empty. Save read only the draft. Opening the field never copied the saved number into it.
- **Error class:** A form displays and submits different values.
- **Guard:** `space-screen.browser.test.ts` rejects a negative estimate, saves a valid one, saves it unchanged and checks that explicitly clearing the field sends `null` and leaves it empty when reopened.
