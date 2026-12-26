### A shared part missed what its first real screen needed

- **What happened:** In the photo editor, sliders from -100 to 100 were half blue at 0, and on a touch screen the buttons of a `Notice` took taps only 28 px high.
- **Root cause:** The slider behaviour draws the fill from the start of the track, and `Slider` did not move it. `Notice` had no rule for a coarse pointer, unlike other small buttons.
- **Error class:** A shared control is built without one of the cases its values or its pointer can have.
- **Guard:** `slider-zero.browser.test.ts` measures the fill on ranges on both sides of 0 and beside it, `notice-touch.browser.test.ts` taps the areas of the notice buttons and measures every combination of sign, title, words and deeds with touch against the mouse, and the photo editor's measuring test opens its messages.
