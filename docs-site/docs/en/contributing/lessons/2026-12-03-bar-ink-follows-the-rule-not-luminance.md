### A floating bar in a light app colour wrote in black

- **What happened:** On Grids' green the `UnsavedBar` showed "1 Änderung nicht gespeichert" and "Verwerfen" in black. The maintainer's rule for the floating bars says their ink is white in light.
- **Root cause:** The bar chose its ink by the luminance of the app's colour: white on dark colours, black on light ones. Grids' green, Notebooks' yellow and other light colours got black ink, which reads at 4.5:1 but is not the agreed look.
- **Error class:** A shared look follows a computed rule (any readable ink) instead of the decided one (white ink on a surface made dark enough).
- **Guard:** `floating-bars.browser.test.ts` checks for every app colour in the list that the words, count, dot and text buttons are painted white, that white reads on the surface at 4.5:1 or more, that the filled action is white with the surface's colour as its words, and that only yellow, ochre and brown colours take the neutral surface.
