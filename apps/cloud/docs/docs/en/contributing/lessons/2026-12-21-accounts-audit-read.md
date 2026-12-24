### An unreadable group history looked empty

- **What happened:** An administrator opening a group during an audit outage saw no activity or explanation.
- **Root cause:** The group page returned an empty array both when the read failed and when it found no recent changes.
- **Error class:** A failed read and an empty result share the same state.
- **Guard:** The group page render test makes an audit read fail and checks for a retry action. It also checks that a person without audit access triggers no audit read and sees no history.
