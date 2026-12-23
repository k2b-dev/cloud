### Forward beside a message took the open reply

- **What happened:** Forward in a message's menu turned the conversation's open reply draft into a forward. The draft kept its number, but its subject and quoted text changed. The reply could be old or written by a colleague.
- **Root cause:** The menu and the reply box's own mode choice shared one path. A conversation has one open draft, so the path changed that draft instead of asking whether the person meant it.
- **Error class:** An action on one thing silently changes another thing that already exists.
- **Guard:** `MailReplyBox.behavior.test.tsx` opens Forward beside a message while a reply draft exists. It checks that no write happens and that the person reads why, and that the box's own choice still switches.

The same second look found smaller faults:

- A menu entry's keys in the search had a frame around the frame: the search's rule for its own keys also reached the shared key component. `global-search.port.browser.test.ts` checks that the key chip keeps its own edge and gets no second one.
- The last button in the foot of the dashboard was cut on a phone, because that line was not among the lines that wrap. `board.browser.test.ts` now uses a foot as long as the real one.
- A long note name faded out in the sidebar without a hint. `notebook-sidebar.browser.test.ts` reads the hint under the pointer.
- An empty list in a notebook kept saying that there is nothing yet when it could not be read again. It now says so and offers a retry. `attachments.browser.test.ts` answers twice with an error, then with a file.
- A search in Mail that could not be loaded kept the old messages, as intended, but offered no retry. `mail-v2.browser.test.ts` lets the first request fail and presses **Try again**.
