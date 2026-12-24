### A short setting label sat above the middle of its input

- **What happened:** The name label in notebook settings sat eight pixels above the centre of its input on a wide screen.
- **Root cause:** A control spanned the label and hint tracks. Even without a hint, the label occupied just the first track.
- **Error class:** A grid reserves space for absent content.
- **Guard:** The notebook settings browser test compares the centres of the name and input on desktop. It also checks required controls, the variable list, and discarding a draft on desktop and phone.
