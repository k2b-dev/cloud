### The voice command for clearing a signature differed from the button text

- **What happened:** On a tablet the German button said “Leeren”. Its accessible name was “Zeichnung löschen”, so a person using voice control could not identify it by the word on the screen.
- **Root cause:** The drawing dialog used a shared caption and a separate translation for the longer accessible name. The German translations used different verbs.
- **Error class:** A translated accessible name omits the visible label.
- **Guard:** `signature.browser.test.ts` finds the German drawing actions by their visible words, then clears a stroke by the same name after a narrower viewport hides the captions.
