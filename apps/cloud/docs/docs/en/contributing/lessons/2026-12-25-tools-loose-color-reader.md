### A color field showed another color than the one typed

- **What happened:** The tools website read `217.2, 91%, 60%` as a red and `12.5, 30, 40` as red 5, without an error, and copy could give `rgb(rgb(…))`.
- **Root cause:** The readers searched the text for three whole numbers, so a match could start after a decimal point, and copy wrapped the typed text instead of the parsed color.
- **Error class:** A reader that takes a part of the input for the whole value.
- **Guard:** The color readers match the whole field, tests cover accepted and refused forms, and a browser test lets the browser read what copy gives.
