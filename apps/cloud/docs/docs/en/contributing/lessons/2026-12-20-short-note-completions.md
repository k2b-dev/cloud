### The final line of a short note lost its command menu

- **What happened:** CodeMirror offered commands for a slash but placed the list outside the viewport.
- **Root cause:** The editor deducted a floating toolbar margin from its own box while a separate sibling held the empty space. The last line appeared to fall inside the margin.
- **Error class:** A scroll margin and its reserved space belong to different layout boxes.
- **Guard:** `note-preview.browser.test.ts` chooses a heading with the pointer on a short note, both on a phone and after switching notes on desktop. The offline editor suite covers keyboard navigation, filtering and dismissal in both modes.
