### A rail lost a focus the phone took while its module was still loading

- **What happened:** A person focused an entry of the rail and the window narrowed to a phone before the rail's module (`rail-base`) had arrived. The browser let go of the hidden entry, and once the module came it found no focus to hand on, so the focus stayed on the page itself. Found while fixing #5214.
- **Root cause:** The module learned which focus it held only from the moment it was there: the element that had the focus as the frame attached, then its own listeners.
- **Error class:** State that a lazy module needs is observed only after the module loads, so an event before it is lost.
- **Guard:** The frame entry notes the last focus in the sidebar and on its seam and hands it to the module. `attach.browser.test.ts`, "a focus the phone takes while the rail's module still loads is handed on once it is there", holds the module back until after the phone took the rail. It fails on the code before the fix in Chromium and WebKit.
