### A short value stands alone after its label is gone

- **What happened:** The details of an app in Administration ended with "only when stopped" without saying what is possible only then.
- **Root cause:** The section "More" shows a short value, written to complete a label, as a line of its own with no label.
- **Error class:** A text written as the value of a label and shown without that label.
- **Guard:** The browser test of the Apps page expects the full sentence for a running app and for an app that never started, and the short words in the line "Access".
