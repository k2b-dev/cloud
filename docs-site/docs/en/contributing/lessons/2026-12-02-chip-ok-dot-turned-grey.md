### A shared dot rule changed marks that were not an OK state

- **What happened:** after the OK dot became neutral, an OK chip drew a grey dot on its green ground, and the unread mark of a row and the "new" dot of a sidebar entry turned grey as well.
- **Root cause:** the rule changed `.k2-dot[data-status="ok"]` for every consumer. The dot inside a tinted chip belongs to the chip's colours, and "unread" and "new" reused the OK state as a signal. The before-and-after images showed the dot alone.
- **Error class:** a shared selector that carries several meanings is changed for one of them.
- **Guard:** unread rows and new entries use a dot status of their own, `new`. `quiet-state.browser.test.ts` checks the quiet OK dot, the dot of a full chip in light and dark, and the unread mark; `nav.browser.test.ts` checks the new dot. Images for a change of a shared mark show each place that uses it.
