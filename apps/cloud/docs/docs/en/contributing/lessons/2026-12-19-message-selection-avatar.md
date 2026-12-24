### Selecting Mail Hid the Sender

- **What happened:** Moving down the inbox replaced each sender's avatar with a checkbox in turn.
- **Root cause:** Message rows inherited a general list rule that places the selection control over the leading image.
- **Error class:** A hover state hides persistent information or changes the meaning of a click target.
- **Guard:** Mail browser tests check the avatar before and during hover and after selection in the wide table, the reading pane and on phones. They also check that the selection and read controls have separate targets.
