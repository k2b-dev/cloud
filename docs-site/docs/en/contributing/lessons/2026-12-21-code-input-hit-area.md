### Taps missed the code input

- **What happened:** Typing worked after Tab or a click between boxes. Clicking a digit box left the code input unfocused.
- **Root cause:** The positioned boxes painted over the transparent input and intercepted pointer events.
- **Error class:** A visual layer blocks interaction with the control it represents.
- **Guard:** The form controls browser test clicks and taps the centre of every box and checks that the real input takes focus.
