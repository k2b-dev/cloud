### An approval card cut off its buttons on narrow screens

- **What happened:** On a phone, an approval whose confirm label takes several lines showed cut buttons: the card kept its reserved height, the quiet line lost its second line, and the buttons ran out of the card, on a v1 surface over the next section.
- **Root cause:** Below 35 rem a `NoticeRow` with a reserve had a fixed `block-size`, computed for an action area of 40 px, while its buttons may wrap (`Button wrap`).
- **Error class:** A reserved size written as a fixed size, so content that outgrows the reserve is cut instead of growing the box.
- **Guard:** `packages/ui/src/surfaces/notice-card.browser.test.ts` renders a wrapped action at 390 and 320 px, with and without the eyebrow, and checks that every button stands below the text and inside the card. `notice-row-reserve.browser.test.ts` renders the server's row and the island's, and checks that the row is as high as its content, keeps that height and what stands below through the running answer and the load, and takes its content's height as a receipt.
