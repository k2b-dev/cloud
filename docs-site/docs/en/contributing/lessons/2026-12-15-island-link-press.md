### An island replaced a link during a click

- **What happened:** Switching from Groups to History in Code administration sometimes took two clicks.
- **Root cause:** The island mounted between pressing and releasing the History link. The browser received the release on a new element and sent no click or navigation request.
- **Error class:** Replacing the target of an unfinished pointer gesture.
- **Guard:** `packages/ssr/test/engine/island-focus.engine.test.ts` loads the island while the mouse is down on a child of the link. Releasing on the link must navigate in one click. Releasing outside it must let the island mount and leave the URL unchanged.
