### Keep the visible rows when a short final page replaces the loading row

- **What happened:** After retrying a failed page and scrolling to the bottom of the notifications table in WebKit, the last rows appeared briefly and the view jumped back up.
- **Root cause:** While the table moved spacers around a focused row, the browser temporarily reduced the scroll offset. Measuring the new rows before the first update finished replaced the saved position with that temporary value.
- **Error class:** A second layout measurement captured an intermediate scroll position.
- **Guard:** The virtual rows keep the pending offset until the spacers settle. The short final page test in `virtual-list.browser.test.ts` checks the offset and focus. The Accounts activity browser test follows a retry through to the last batch on desktop and phone.
