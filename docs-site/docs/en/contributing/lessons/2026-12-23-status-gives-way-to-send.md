### The status beside a button gives way, never the button

- **What happened:** In a narrow reading column the reply bar said why Send waits, ran out of the card, and pushed Send out of view. On the phone the list mode in the mailbox menu opened outside the window. The result menu of the global search showed the text "shift+mod+enter" instead of keycaps.
- **Root cause:** The group with the status and Send could not shrink, so the ellipsis on the status never applied. The mailbox menu used `keepFocus` on the phone, which is for flat menus only and turns the sheet off. A menu entry accepts words as keys, such as "F2", and a combination passed as a string is drawn as it stands.
- **Error class:** A layout that was only looked at with its shortest text, and a raw value that is valid for a prop but wrong for the reader.
- **Guard:** `mail-v2-compose.browser.test.ts` puts a long reason into the bar at three widths and measures Send. `mail-v2.browser.test.ts` measures the choices of the list mode at 390 px. The rule `v2-menu-keys` reports a key combination that does not go through `menuKeys()`.
