### Surface tints disappear on a reception wash

- **What happened:** Venue status and hours highlights, consent document marks, and changed-document panels lost their separation from the visitor page background. Document separators became barely visible.
- **Root cause:** Tints meant for a white surface were reused on a tinted wash carrying the same hue. The original contrast checks covered text on the tint but omitted the tint's edge, document marks, separators, and hours bars on their actual grounds.
- **Error class:** A tint meant for a white surface used on a tinted wash.
- **Guard:** `MinimalLayout.reception.browser.test.ts`, Core's `visitor-pages.browser.test.ts`, and Venue's `guest-pages.browser.test.ts` pin reception geometry and contrast against browser-painted backgrounds in light and dark, including blue and orange venue colours. Text keeps at least 4.5:1 and hours bars at least 3:1 against both their track and the wash. In light, opaque surfaces with soft accent hairlines, separators, and sign fills remain distinct; in dark the tints keep their hue. They stay apart from the wash without treating decorative edges as meaningful shapes.
