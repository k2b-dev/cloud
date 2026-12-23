### Virtual activity rows lost their connecting line

- **What happened:** The Files activity page showed isolated markers even within one day.
- **Root cause:** Each item in the virtual feed has its own container. The next event is never a sibling in that container.
- **Error class:** A visual relationship between records depended on adjacent DOM elements in a virtual list.
- **Guard:** `History.browser.test.ts` measures the one-pixel lines before and after a group of twelve moves and checks that the last marker has no line. Files passes `connected` from the full day to each visible event.
