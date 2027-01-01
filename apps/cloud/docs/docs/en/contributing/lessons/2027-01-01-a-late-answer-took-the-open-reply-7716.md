### A late answer put the person into another reply

- **What happened:** A person pressed **Undo** and answered somebody else while Mail still waited for the server. The returned reply then replaced the open one and took the caret, so the next words went to the wrong person. In the same way, **Reply** pressed while **Reply all** still waited was ignored, and the reply went to everybody ([#7716](https://github.com/k2b-dev/cloud/issues/7716)).
- **Root cause:** Each answer acted on the reply box as it was when the request began. Undo opened its draft without asking what was open by then. A change between the kinds of reply returned early while another one ran, and the editor it loaded afterwards put the caret at the start.
- **Error class:** An answer that arrives late acts on the state of its request and not on what the person does now.
- **Guard:** `mail-reply-late-answers.browser.test.ts` holds the answers to Undo and to a change between Reply and Reply all. Each one comes late, as an error, or not at all, at 390 and 1440 px. The test compares the words, the caret, and the recipients on the screen, in the stored draft, and after Send.
