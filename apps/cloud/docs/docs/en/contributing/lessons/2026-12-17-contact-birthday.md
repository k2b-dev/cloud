### Invalid Birthdays Passed Validation

- **What happened:** Typing an invalid date and saving closed the editor with the previous birthday. Moving the field while expanding the form could also discard the typed text.
- **Root cause:** The date control keeps the last valid date in the draft and marks the typed text as invalid. The save button outside the form skipped that check.
- **Error class:** A custom save action bypasses field validation.
- **Guard:** A browser test types an impossible birthday, expands the form and checks that saving returns focus to the field without sending a request. It then corrects the date and checks the saved value.
