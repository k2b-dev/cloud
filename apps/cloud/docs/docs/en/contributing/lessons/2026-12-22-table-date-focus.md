### The first arrow in a date cell could change the month

- **What happened:** Opening a date cell and quickly pressing ArrowRight and Enter could turn the calendar back a month, leaving the picker open.
- **Root cause:** The popover focused its first button before a timer moved focus to the selected day. That button went to the previous month.
- **Error class:** A second focus move races with input on a visible control.
- **Guard:** The popover now focuses the calendar's tab stop on entry. The editable table test checks the first focus event on both opens, focus return after Escape, the next day, and the saved value.
