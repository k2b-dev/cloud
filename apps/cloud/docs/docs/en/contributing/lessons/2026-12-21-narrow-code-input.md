### Code boxes extended past the input

- **What happened:** The last digit of a verification code fell outside the field on a narrow phone. Tapping that digit missed the input.
- **Root cause:** The flex group kept the combined width of six boxes and five gaps even when the native input had less room.
- **Error class:** A visual layer and its input disagree about the available width.
- **Guard:** The form controls browser test compares the last box with the end of the input and taps all six boxes in a narrow field.
